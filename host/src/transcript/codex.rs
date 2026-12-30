//! Codex rollouts (docs/extension.md section 11.3): `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-
//! <thread id>.jsonl`. A line is `{ timestamp, ordinal, type, payload }`. The `item_completed`
//! events carry the app-server's items in PascalCase with snake_case fields; this reader turns
//! them into the camelCase items of the app-server and lets `session::codex::Parser` map them,
//! so a rollout and a driven stream give the same events.
use super::{
    exec::{Script, unescaped},
    item::{After, Asked, Edit, EditKind, End, Item, line_time, no_file},
    limit,
};
use crate::{
    approval::asks::Seen,
    journal::Ran,
    session::{
        Fact,
        codex::{Parser, command_of, is_subagent},
    },
    usage::codex::from_rollout,
};
use serde_json::{Map, Value, json};

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// `CommandExecution` becomes `commandExecution`.
fn camel_type(kind: &str) -> String {
    let mut chars = kind.chars();
    match chars.next() {
        Some(first) => first.to_lowercase().chain(chars).collect(),
        None => String::new(),
    }
}

fn duration_ms(item: &Value) -> Option<i64> {
    let d = item.get("duration")?;
    let secs = d.get("secs")?.as_i64()?;
    let nanos = d.get("nanos").and_then(Value::as_i64).unwrap_or(0);
    Some(secs * 1000 + nanos / 1_000_000)
}

/// A rollout item in the form of the app-server's items.
pub fn app_item(item: &Value) -> Value {
    let kind = camel_type(text(item, "type").unwrap_or(""));
    let mut out = Map::new();
    out.insert("type".to_owned(), json!(kind));
    if let Some(id) = item.get("id") {
        out.insert("id".to_owned(), id.clone());
    }
    if let Some(status) = item.get("status") {
        out.insert("status".to_owned(), status.clone());
    }
    match kind.as_str() {
        "commandExecution" => {
            let command = command_of(item);
            out.insert("command".to_owned(), json!(command));
            out.insert("commandActions".to_owned(), json!([{ "command": command }]));
            if let Some(code) = item.get("exit_code") {
                out.insert("exitCode".to_owned(), code.clone());
            }
            if let Some(output) = item.get("aggregated_output") {
                out.insert("aggregatedOutput".to_owned(), output.clone());
            }
            if let Some(ms) = duration_ms(item) {
                out.insert("durationMs".to_owned(), json!(ms));
            }
        }
        "agentMessage" => {
            let body = item
                .get("content")
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| text(p, "text"))
                        .collect::<Vec<_>>()
                        .join("")
                })
                .or_else(|| text(item, "text").map(str::to_owned))
                .unwrap_or_default();
            out.insert("text".to_owned(), json!(body));
            for key in ["phase", "delivery", "questions"] {
                if let Some(v) = item.get(key) {
                    out.insert(key.to_owned(), v.clone());
                }
            }
        }
        "userMessage" => {
            let parts: Vec<Value> = item
                .get("content")
                .and_then(Value::as_array)
                .map(|parts| {
                    parts
                        .iter()
                        .filter_map(|p| text(p, "text"))
                        .map(|t| json!({ "type": "text", "text": t }))
                        .collect()
                })
                .unwrap_or_default();
            out.insert("content".to_owned(), Value::Array(parts));
        }
        "mcpToolCall" => {
            for key in ["server", "tool", "arguments"] {
                if let Some(v) = item.get(key) {
                    out.insert(key.to_owned(), v.clone());
                }
            }
        }
        "extension" => {
            for key in ["kind", "durationMs"] {
                if let Some(v) = item.get(key) {
                    out.insert(key.to_owned(), v.clone());
                }
            }
        }
        "webSearch" => {
            if let Some(q) = item.get("query") {
                out.insert("query".to_owned(), q.clone());
            }
        }
        "collabAgentToolCall" | "subAgentActivity" => {
            for (from, to) in [
                ("agent_id", "agentId"),
                ("receiver_thread_id", "receiverThreadId"),
                ("prompt", "prompt"),
                ("description", "description"),
                ("tool", "tool"),
            ] {
                if let Some(v) = item.get(from) {
                    out.insert(to.to_owned(), v.clone());
                }
            }
        }
        _ => {}
    }
    Value::Object(out)
}

/// When the item of a line of `at` began: the line comes with its end.
fn began(payload: &Value, item: &Value, at: i64) -> Option<i64> {
    let said = payload.get("started_at_ms").and_then(Value::as_i64);
    let began = said.or_else(|| Some(at - duration_ms(item)?))?;
    Some(began.min(at))
}

/// The kinds of items that run: a rollout shows their end only, so their start is implied.
fn runs(kind: &str) -> bool {
    matches!(
        kind,
        "commandExecution"
            | "mcpToolCall"
            | "webSearch"
            | "extension"
            | "collabAgentToolCall"
            | "subAgentActivity"
    )
}

/// The reader of one rollout.
#[derive(Debug, Default)]
pub struct Reader {
    parser: Parser,
    /// The plans, commentary, final message and reasoning of the rollout (section 9.2).
    steps: crate::steps::CodexReader,
    model: Option<String>,
    unknown: Vec<String>,
    /// What the rollout said last of the limits of the account.
    windows: Value,
    /// The turn that ended last, and how, until another one starts.
    over: Option<(String, End)>,
    /// The conversation called LEMON (docs/desktop.md chapter 6): the lines of its calls are read
    /// too. They stand there before anybody is asked, and say what became of a call without an item.
    follow: bool,
    /// The calls without an output yet.
    calls: Vec<Open>,
    /// The calls that have their output, and a command of theirs goes on.
    going_on: Vec<GoesOn>,
    /// Commands the person cut together with their turn. The item of one that ran comes after the
    /// end of the turn; one that never ran has none.
    cut: Vec<Cut>,
}

/// A call of the model that has no output yet.
#[derive(Debug)]
struct Open {
    call: String,
    at: i64,
    /// What its script asks for and no item named yet.
    script: Script,
    /// An item of it came.
    named: bool,
    /// The items nobody let run: the output says whether the person refused them or stopped the turn.
    declined: Vec<Asked>,
}

/// A call whose script stopped waiting for a command (`Script::waits`): the item of the command comes
/// when the command has ended.
#[derive(Debug)]
struct GoesOn {
    call: String,
    commands: Vec<String>,
    /// When the call had its output.
    at: i64,
}

/// So many of them are kept: a server never ends.
const GOING_ON: usize = 64;

/// A command that was cut: when it was asked for, and as whose call.
#[derive(Debug)]
struct Cut {
    began: i64,
    at: i64,
    call: String,
    command: String,
}

/// A command that no item tells of, as the events of one that nobody let run.
fn refused(began: i64, at: i64, call: &str, command: &str, why: &str) -> [Item; 2] {
    let start = Fact::Command {
        call: call.to_owned(),
        command: command.to_owned(),
        shell: None,
        subagent: None,
    };
    let end = Fact::CommandEnd {
        call: call.to_owned(),
        exit: None,
        failed: true,
        output: why.to_owned(),
        duration: None,
        declined: true,
    };
    [(began, start), (at, end)].map(|(at, fact)| Item::Facts {
        at,
        facts: vec![fact],
    })
}

/// The output of a call as one text.
fn output_of(payload: &Value) -> String {
    match payload.get("output") {
        Some(Value::String(output)) => output.clone(),
        Some(Value::Array(parts)) => parts
            .iter()
            .filter_map(|part| text(part, "text"))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Why a call was not let through, when its output says so: what a hook answered, or
/// `rejected by user`. The message stands in the output as Rust prints it, one text in another.
fn rejected(output: &str) -> Option<String> {
    let (_, after) = output.split_once("Rejected(\\\"")?;
    let (why, _) = after.rsplit_once("\\\")")?;
    Some(unescaped(&unescaped(why)))
}

/// Whether a script with this output can have left a command running, which no item named by then:
/// it waited for as long as it waits at most, or runs on itself.
fn left_running(script: &Script, output: &str) -> bool {
    /// The time in the output is cut to a tenth of a second.
    const CUT: f64 = 100.0;
    let took = || {
        let (_, after) = output.split_once("Wall time ")?;
        let seconds = after.split_whitespace().next()?;
        seconds.parse::<f64>().ok()
    };
    output.starts_with("Script running")
        || output.starts_with("Script completed")
            && took().is_some_and(|seconds| seconds * 1000.0 + CUT >= script.waits as f64)
}

/// What Codex writes in place of the output of a call that the person stopped.
fn aborted(output: &str) -> bool {
    output.starts_with("aborted by user")
}

/// LEMON's own MCP servers, of the app and of the extension: their calls are reports, not work.
fn is_own(item: &Value) -> bool {
    text(item, "type") == Some("McpToolCall")
        && matches!(text(item, "server"), Some("lemonade" | "lemon"))
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reads the conversation as one that called LEMON.
    pub fn follow(mut self) -> Self {
        self.follow = true;
        self.parser.asides = true;
        self
    }

    /// A reader of the same file from its first line.
    pub fn again(&self) -> Self {
        if self.follow {
            Self::new().follow()
        } else {
            Self::new()
        }
    }

    pub fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown)
    }

    /// Whether a command was cut whose item can still come.
    pub fn holds(&self) -> bool {
        !self.cut.is_empty()
    }

    /// The commands that were cut and got no item: they never ran.
    pub fn let_go(&mut self) -> Vec<Item> {
        std::mem::take(&mut self.cut)
            .into_iter()
            .flat_map(|cut| {
                let asked = Asked {
                    at: cut.at,
                    child: None,
                    call: cut.call.clone(),
                    tool: "Bash".to_owned(),
                    input: json!({ "command": cut.command }),
                };
                refused(cut.began, cut.at, &cut.call, &cut.command, "")
                    .into_iter()
                    .chain([asked.seen(Seen::Stopped)])
            })
            .collect()
    }

    fn model_change(&mut self, to: &str, items: &mut Vec<Item>, at: i64) {
        if to.is_empty() {
            return;
        }
        if let Some(from) = &self.model
            && from != to
        {
            items.push(Item::Facts {
                at,
                facts: vec![Fact::Model {
                    from: Some(from.clone()),
                    to: to.to_owned(),
                    reason: None,
                }],
            });
        }
        self.model = Some(to.to_owned());
    }

    /// What one line says.
    pub fn line(&mut self, line: &Value, fallback: i64) -> Vec<Item> {
        let at = line_time(line).unwrap_or(fallback);
        let payload = line.get("payload").unwrap_or(&Value::Null);
        let mut items = Vec::new();
        let parsed = self.steps.rollout_line(line, at);
        if !parsed.steps.is_empty() || !parsed.thinking.is_empty() {
            items.push(Item::Steps { parsed });
        }
        match text(line, "type").unwrap_or("") {
            "session_meta" => items.push(Item::Meta {
                at,
                id: text(payload, "id").map(str::to_owned),
                cwd: text(payload, "cwd").map(str::to_owned),
                model: None,
                subagent: is_subagent(payload),
            }),
            "turn_context" => {
                if let Some(model) = text(payload, "model") {
                    self.model_change(model, &mut items, at);
                }
            }
            "event_msg" => self.event(payload, at, &mut items),
            "response_item" if self.follow => self.response(payload, at, &mut items),
            // Replays of what the items say, and bookkeeping.
            "response_item" | "world_state" | "token_usage_record" | "compacted" => {}
            other => self.unknown.push(other.to_owned()),
        }
        items
    }

    /// A call of the model or its output, in a conversation that called LEMON.
    fn response(&mut self, payload: &Value, at: i64, items: &mut Vec<Item>) {
        let Some(call) = text(payload, "call_id").map(str::to_owned) else {
            return;
        };
        match text(payload, "type").unwrap_or("") {
            "custom_tool_call" | "function_call" | "local_shell_call" => {
                let script = text(payload, "input").map(Script::of).unwrap_or_default();
                items.push(Item::Ran {
                    at,
                    call: call.clone(),
                    how: Ran::Began,
                });
                self.calls.push(Open {
                    call,
                    at,
                    script,
                    named: false,
                    declined: Vec::new(),
                });
            }
            "custom_tool_call_output" | "function_call_output" | "local_shell_call_output" => {
                if let Some(index) = self.calls.iter().position(|open| open.call == call) {
                    let open = self.calls.remove(index);
                    self.output(open, &output_of(payload), at, items);
                }
            }
            _ => {}
        }
    }

    /// The call has its output. What its script asked for and no item named was refused by a hook, or
    /// cut before it ran; else the script did not come to it.
    fn output(&mut self, open: Open, output: &str, at: i64, items: &mut Vec<Item>) {
        let why = rejected(output);
        let how = if aborted(output) {
            Seen::Stopped
        } else {
            Seen::Refused
        };
        let unnamed = !open.script.commands.is_empty() && open.declined.is_empty();
        if unnamed && why.is_none() && left_running(&open.script, output) {
            items.push(Item::Ran {
                at,
                call: open.call.clone(),
                how: Ran::Behind,
            });
            self.going_on.push(GoesOn {
                call: open.call,
                commands: open.script.commands,
                at,
            });
            let extra = self.going_on.len().saturating_sub(GOING_ON);
            items.extend(self.going_on.drain(..extra).map(|of| Item::Ran {
                at,
                call: of.call,
                how: Ran::Never,
            }));
            return;
        }
        // Each item of the call has times of its own; the call itself waited for an answer.
        let ran = if open.named || why.is_some() {
            Ran::Never
        } else {
            Ran::Ended
        };
        items.push(Item::Ran {
            at,
            call: open.call.clone(),
            how: ran,
        });
        let refusals = open.declined.len();
        items.extend(open.declined.into_iter().map(|asked| asked.seen(how)));
        // An item that was declined has the refusal the output tells of.
        let unnamed = open.script.commands.into_iter().enumerate();
        for (index, command) in unnamed {
            let call = match index {
                0 => open.call.clone(),
                _ => format!("{}#{index}", open.call),
            };
            if how == Seen::Stopped {
                self.cut.push(Cut {
                    began: open.at,
                    at,
                    call,
                    command,
                });
            } else if let Some(why) = why.as_ref().filter(|_| refusals == 0) {
                // A script ends with its first command that is refused.
                items.extend(refused(open.at, at, &call, &command, why));
                return;
            }
        }
    }

    /// An item of a called conversation: when it ran, and what that says of the request for it.
    fn follow_item(&mut self, payload: &Value, item: &Value, at: i64, items: &mut Vec<Item>) {
        let kind = text(item, "type").unwrap_or("");
        let Some(id) = text(item, "id") else {
            return;
        };
        let mut open = None;
        // Its call had an output before: it is none of the calls that run now.
        let mut late = None;
        let (tool, input) = match kind {
            "CommandExecution" => {
                let command = command_of(item);
                self.cut.retain(|cut| cut.command != command);
                let named = |open: &Open| open.script.commands.iter().position(|c| *c == command);
                open = self.calls.iter().position(|open| named(open).is_some());
                if let Some(open) = open.map(|index| &mut self.calls[index])
                    && let Some(at) = named(open)
                {
                    open.script.commands.remove(at);
                }
                if open.is_none() {
                    late = self.went_on(&command, at, items);
                }
                ("Bash".to_owned(), json!({ "command": command }))
            }
            "FileChange" => {
                open = (self.calls.iter()).position(|open| !open.script.patches.is_empty());
                let patch = open.map(|index| self.calls[index].script.patches.remove(0));
                let input = match patch {
                    Some(patch) => json!({ "command": patch }),
                    None => {
                        let paths = item.get("changes").and_then(Value::as_object);
                        json!({ "paths": paths.map(|c| c.keys().collect::<Vec<_>>()) })
                    }
                };
                ("apply_patch".to_owned(), input)
            }
            "McpToolCall" => (
                format!(
                    "mcp__{}__{}",
                    text(item, "server").unwrap_or(""),
                    text(item, "tool").unwrap_or("")
                ),
                item.get("arguments").cloned().unwrap_or(Value::Null),
            ),
            _ => return,
        };
        let open = open.or(self.calls.len().checked_sub(1).filter(|_| late.is_none()));
        if let Some(open) = open {
            self.calls[open].named = true;
        }
        let asked = Asked {
            at,
            child: None,
            call: id.to_owned(),
            tool,
            input,
        };
        if text(item, "status") == Some("declined") {
            match open {
                Some(open) => self.calls[open].declined.push(asked),
                None => items.push(asked.seen(Seen::Refused)),
            }
            return;
        }
        items.push(asked.seen(Seen::Started));
        let began = began(payload, item, at).unwrap_or(at);
        let times = [
            Some((began, Ran::Began)),
            late.map(|at| (at, Ran::Behind)),
            Some((at, Ran::Ended)),
        ];
        for (at, how) in times.into_iter().flatten() {
            items.push(Item::Ran {
                at,
                call: id.to_owned(),
                how,
            });
        }
    }

    fn event(&mut self, payload: &Value, at: i64, items: &mut Vec<Item>) {
        match text(payload, "type").unwrap_or("") {
            "item_started" | "item_completed" => {
                let completed = text(payload, "type") == Some("item_completed");
                let item = payload.get("item").unwrap_or(&Value::Null);
                if self.follow && completed {
                    self.follow_item(payload, item, at, items);
                }
                self.item(payload, item, completed, at, items);
                // The command an interrupt cut is told after the end of its turn: that turn is
                // still over.
                if let Some((turn, end)) = &self.over
                    && text(payload, "turn_id") == Some(turn)
                {
                    items.push(Item::Idle { at, end: *end });
                }
            }
            "token_count" => {
                if let Some(windows) = payload.get("rate_limits").filter(|w| !w.is_null()) {
                    self.windows = windows.clone();
                }
                if let Some(snap) = from_rollout(payload) {
                    items.push(Item::Snapshot {
                        at,
                        snap,
                        model: self.model.clone(),
                    });
                }
            }
            "thread_settings_applied" => {
                if let Some(model) = payload
                    .get("thread_settings")
                    .and_then(|s| text(s, "model"))
                {
                    self.model_change(model, items, at);
                }
            }
            "task_started" => {
                self.over = None;
                items.extend(self.let_go());
            }
            "task_complete" | "turn_complete" => {
                // Only a turn that an error ended names one: a limit was reached, or the account
                // does not have the model.
                let error = payload.get("error").filter(|error| !error.is_null());
                let end = if error.is_some() {
                    End::Failed
                } else {
                    End::Done
                };
                let key = text(payload, "turn_id").map_or_else(|| at.to_string(), str::to_owned);
                items.extend(error.and_then(|e| limit::of_codex(e, &self.windows, at, &key)));
                self.end_turn(payload, end, at, items);
            }
            "turn_aborted" => self.end_turn(payload, End::Interrupted, at, items),
            "user_message"
            | "agent_message"
            | "agent_reasoning"
            | "mcp_startup_complete"
            | "context_compacted"
            | "turn_diff"
            | "web_search_end"
            | "exec_command_end"
            | "patch_apply_end" => {}
            other => self.unknown.push(format!("event_msg/{other}")),
        }
    }

    /// When the call of `command` had its output, if the command went on after it and ends now: like every
    /// item it has times of its own.
    fn went_on(&mut self, command: &str, at: i64, items: &mut Vec<Item>) -> Option<i64> {
        let place = |of: &GoesOn| of.commands.iter().position(|c| c == command);
        let index = self.going_on.iter().position(|of| place(of).is_some())?;
        let of = &mut self.going_on[index];
        let since = of.at;
        if let Some(place) = place(of) {
            of.commands.remove(place);
        }
        if of.commands.is_empty() {
            let of = self.going_on.remove(index);
            items.push(Item::Ran {
                at,
                call: of.call,
                how: Ran::Never,
            });
        }
        Some(since)
    }

    fn end_turn(&mut self, payload: &Value, end: End, at: i64, items: &mut Vec<Item>) {
        self.over = text(payload, "turn_id").map(|turn| (turn.to_owned(), end));
        // A call without an output gets none any more.
        for open in std::mem::take(&mut self.calls) {
            let cut = if end == End::Interrupted {
                "aborted by user"
            } else {
                ""
            };
            self.output(open, cut, at, items);
        }
        items.push(Item::Idle { at, end });
    }

    /// One item, with the line's `payload`, which says when it started and was completed.
    fn item(
        &mut self,
        payload: &Value,
        item: &Value,
        completed: bool,
        at: i64,
        items: &mut Vec<Item>,
    ) {
        let kind = text(item, "type").unwrap_or("");
        if kind == "FileChange" {
            if completed {
                self.file_change(item, at, items);
            }
            return;
        }
        if kind == "Reasoning" || kind == "Plan" || is_own(item) {
            return;
        }
        let converted = app_item(item);
        let converted_kind = text(&converted, "type").unwrap_or("").to_owned();
        let mut facts = Vec::new();
        let mut signals = Vec::new();
        let mut feed = |parser: &mut Parser, method: &str| {
            let message = json!({ "method": method, "params": {
                "item": converted,
                "startedAtMs": payload.get("started_at_ms"),
                "completedAtMs": payload.get("completed_at_ms"),
            } });
            let parsed = parser.message(&message);
            signals.extend(parsed.signals);
            parsed
                .facts
                .into_iter()
                .filter(|f| !matches!(f, Fact::Usage { .. } | Fact::Started { .. }))
                .collect::<Vec<_>>()
        };
        if completed && runs(&converted_kind) {
            facts.extend(feed(&mut self.parser, "item/started"));
            // The line comes with the end. What a command changed is looked for in the time it ran.
            if let Some(began) = began(payload, item, at).filter(|_| self.follow)
                && !facts.is_empty()
            {
                items.push(Item::Facts {
                    at: began,
                    facts: std::mem::take(&mut facts),
                });
            }
        }
        facts.extend(feed(
            &mut self.parser,
            if completed {
                "item/completed"
            } else {
                "item/started"
            },
        ));
        if !facts.is_empty() {
            items.push(Item::Facts { at, facts });
        }
        items.extend(signals.into_iter().filter_map(|s| Item::of_aside(s, at)));
    }

    fn file_change(&mut self, item: &Value, at: i64, items: &mut Vec<Item>) {
        let id = text(item, "id").unwrap_or("").to_owned();
        let status = text(item, "status").unwrap_or("");
        let Some(changes) = item.get("changes").and_then(Value::as_object) else {
            return;
        };
        if status != "completed" {
            let paths: Vec<&String> = changes.keys().collect();
            items.push(Item::Facts {
                at,
                facts: vec![
                    Fact::Tool {
                        call: id.clone(),
                        name: "fileChange".to_owned(),
                        input: json!({ "paths": paths }),
                        subagent: None,
                    },
                    Fact::ToolEnd {
                        call: id,
                        failed: true,
                        declined: status == "declined",
                    },
                ],
            });
            return;
        }
        for (path, change) in changes {
            // A file that was moved is gone at its old place. What it holds now is read where it went.
            if let Some(to) = text(change, "move_path").filter(|to| self.follow && to != path) {
                let edit = |path: &str, kind, before| {
                    Item::Edit(Edit {
                        at,
                        call: id.clone(),
                        name: "fileChange".to_owned(),
                        path: path.to_owned(),
                        kind,
                        before,
                        after: After::default(),
                        subagent: None,
                    })
                };
                items.push(edit(path, EditKind::Delete, None));
                let moved = EditKind::Patch {
                    old: None,
                    new: None,
                    diff: None,
                };
                items.push(edit(to, moved, Some(no_file(to))));
                continue;
            }
            let kind = match text(change, "type").unwrap_or("") {
                "add" => match text(change, "content") {
                    Some(body) => EditKind::Full(body.to_owned()),
                    None => EditKind::Patch {
                        old: None,
                        new: None,
                        diff: None,
                    },
                },
                "delete" => EditKind::Delete,
                _ => EditKind::Patch {
                    old: None,
                    new: None,
                    diff: text(change, "unified_diff").map(str::to_owned),
                },
            };
            items.push(Item::Edit(Edit {
                at,
                call: id.clone(),
                name: "fileChange".to_owned(),
                path: path.clone(),
                before: (text(change, "type") == Some("add")).then(|| no_file(path)),
                kind,
                after: After::default(),
                subagent: None,
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROLLOUT: &str = include_str!("../../tests/journal/fixtures/codex-0.177.4-rollout.jsonl");
    const TRANSCRIPT: &str =
        include_str!("../../tests/journal/fixtures/codex-0.177.4-transcript.jsonl");

    fn read(text: &str) -> (Vec<Item>, Vec<String>) {
        let mut reader = Reader::new();
        let mut items = Vec::new();
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            items.extend(reader.line(&serde_json::from_str(line).unwrap(), 0));
        }
        let unknown = reader.take_unknown();
        (items, unknown)
    }

    fn facts(items: &[Item]) -> Vec<&Fact> {
        items
            .iter()
            .flat_map(|i| match i {
                Item::Facts { facts, .. } => facts.iter().collect::<Vec<_>>(),
                _ => Vec::new(),
            })
            .collect()
    }

    #[test]
    fn c3_the_recorded_transcript_lines_map_like_app_server_items() {
        let (items, unknown) = read(TRANSCRIPT);
        assert!(unknown.is_empty());
        let facts = facts(&items);
        // `npm test`: started and ended with exit 1 and 150 ms.
        assert!(facts.iter().any(|f| matches!(f,
            Fact::Command { command, .. } if command == "npm test")));
        assert!(facts.iter().any(|f| matches!(f,
            Fact::CommandEnd { exit: Some(1), failed: true, duration: Some(150), output, .. }
            if output.contains("failing tests"))));
        assert!(facts.iter().any(|f| matches!(f,
            Fact::CommandEnd { exit: Some(0), failed: false, output, .. } if output == "v24.21.0\n")));
    }

    #[test]
    fn a_chained_command_of_a_rollout_reads_like_the_one_of_the_stream() {
        let chain = "sed -n '1,40p' src/report.js && cat package.json";
        let item = |command: Value| {
            json!({"type": "CommandExecution", "id": "i", "command": command, "parsed_cmd": [
                {"type": "read", "cmd": "sed -n '1,40p' src/report.js"},
                {"type": "read", "cmd": "cat package.json"}]})
        };
        for command in [
            json!(["/usr/bin/zsh", "-lc", chain]),
            json!([
                "C:\\Windows\\powershell.exe",
                "-NoProfile",
                "-Command",
                chain
            ]),
            json!(format!("/usr/bin/zsh -lc \"{chain}\"")),
        ] {
            assert_eq!(
                app_item(&item(command.clone()))["command"],
                chain,
                "{command}"
            );
        }
    }

    #[test]
    fn c3_every_line_type_of_the_rollout_is_mapped_or_known() {
        let (items, unknown) = read(ROLLOUT);
        assert!(unknown.is_empty(), "unknown line types: {unknown:?}");
        // Two turns that ended and one the person stopped, whose command came after its end.
        let ends: Vec<End> = items
            .iter()
            .filter_map(|item| match item {
                Item::Idle { end, .. } => Some(*end),
                _ => None,
            })
            .collect();
        assert_eq!(
            ends,
            [End::Done, End::Done, End::Interrupted, End::Interrupted]
        );
        assert!(matches!(items.last(), Some(Item::Idle { .. })));
        let facts = facts(&items);
        // Prompts, commentary, final answers and commands.
        assert!(facts.iter().any(
            |f| matches!(f, Fact::Prompt { text, .. } if text.starts_with("Make a short plan"))
        ));
        assert!(facts.iter().any(|f| matches!(
            f,
            Fact::Message {
                phase: Some("commentary"),
                ..
            }
        )));
        assert!(facts.iter().any(|f| matches!(
            f,
            Fact::Message {
                phase: Some("final"),
                ..
            }
        )));
        assert!(facts.iter().any(|f| matches!(f, Fact::Command { .. })));
        // The steer of turn 1 is a second user message of the same rollout.
        let prompts = facts
            .iter()
            .filter(|f| matches!(f, Fact::Prompt { .. }))
            .count();
        assert_eq!(prompts, 4);
        // The file change: the add carries the full text, the update a diff.
        let edits: Vec<_> = items
            .iter()
            .filter_map(|i| match i {
                Item::Edit(e) => Some(e),
                _ => None,
            })
            .collect();
        assert_eq!(edits.len(), 2);
        assert!(
            edits
                .iter()
                .any(|e| matches!(&e.kind, EditKind::Full(b) if b == "hello\nworld\n"))
        );
        assert!(edits.iter().any(
            |e| matches!(&e.kind, EditKind::Patch { diff: Some(d), .. } if d.contains("Number(a)"))
        ));
        // Token counts: eleven lines, the last total ends the session's usage.
        let snapshots = items
            .iter()
            .filter(|i| matches!(i, Item::Snapshot { .. }))
            .count();
        assert_eq!(snapshots, 11);
        // The MCP calls of LEMON's own server are not stored, any other would be.
        assert!(
            !facts
                .iter()
                .any(|f| matches!(f, Fact::Tool { name, .. } if name == "lemonade/report_step"))
        );
        // One session line names the folder.
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::Meta { cwd: Some(c), .. } if c == "/work/repo"))
        );
    }

    #[test]
    fn a_model_change_in_the_turn_context_is_a_model_event() {
        let mut reader = Reader::new();
        let line = |model: &str| json!({"timestamp":"2026-12-17T10:00:00.000Z","type":"turn_context","payload":{"model":model}});
        assert!(reader.line(&line("gpt-6.3-astra"), 0).is_empty());
        assert!(reader.line(&line("gpt-6.3-astra"), 0).is_empty());
        let changed = reader.line(&line("gpt-6.3-luna"), 0);
        assert!(matches!(&changed[..], [Item::Facts { facts, .. }]
            if matches!(&facts[0], Fact::Model { from: Some(f), to, .. } if f == "gpt-6.3-astra" && to == "gpt-6.3-luna")));
    }

    // Point 28 of the rehearsal: Codex waits with a tool of its own, named `clocksleep` by the hook
    // and `clock.sleep` by the rollout and the stream.
    /// A server never ends, so only the newest of them are kept: the calls of the others are over.
    #[test]
    fn of_commands_that_outlive_their_calls_the_newest_are_kept() {
        let mut text = String::new();
        for n in 0..=GOING_ON {
            let call = format!("call-{n}");
            let script = "tools.exec_command({cmd:\"npm start\",yield_time_ms:1000})";
            let output = "Script completed\nWall time 1.0 seconds\nOutput:\n";
            for payload in [
                json!({"type": "custom_tool_call", "call_id": call, "name": "exec", "input": script}),
                json!({"type": "custom_tool_call_output", "call_id": call, "output": output}),
            ] {
                let line = json!({"timestamp": "2026-12-26T10:00:00.000Z", "type": "response_item",
                    "payload": payload});
                text += &format!("{line}\n");
            }
        }
        let mut reader = Reader::new().follow();
        let lines = text.lines().map(|line| serde_json::from_str(line).unwrap());
        let items: Vec<Item> = lines.flat_map(|line| reader.line(&line, 0)).collect();
        let of = |wanted: Ran| -> Vec<&str> {
            let calls = items.iter().filter_map(|item| match item {
                Item::Ran { call, how, .. } if *how == wanted => Some(call.as_str()),
                _ => None,
            });
            calls.collect()
        };
        assert_eq!(of(Ran::Behind).len(), GOING_ON + 1);
        assert_eq!(of(Ran::Never), ["call-0"]);
    }

    #[test]
    fn a_wait_of_codex_says_how_long_in_whatever_order_it_is_told() {
        use crate::journal::{Journal, SpoolDoc};
        const RECORDED: &str =
            include_str!("../../tests/journal/fixtures/codex-0.177.4-clock-sleep.jsonl");
        const CALL: &str = "call_0200980e5749490984b5096d9407182e";
        const TOOK: &str = "1797935374651";
        let rollout = |ended: &str| -> Vec<Fact> {
            let mut reader = Reader::new();
            RECORDED
                .lines()
                .map(|line| serde_json::from_str(&line.replace(TOOK, ended)).unwrap())
                .flat_map(|line: Value| reader.line(&line, 0))
                .flat_map(|item| match item {
                    Item::Facts { facts, .. } => facts,
                    _ => Vec::new(),
                })
                .collect()
        };
        let stream = |ended: Option<i64>| -> Vec<Fact> {
            let item = json!({"type":"extension","kind":"clock.sleep","id":CALL,
                "durationMs":30000});
            let mut parser = crate::session::codex::Parser::new();
            let mut told = vec![json!({"method":"item/started","params":{
                "item":item,"startedAtMs":1_000_000}})];
            told.extend(ended.map(
                |at| json!({"method":"item/completed","params":{"item":item,"completedAtMs":at}}),
            ));
            told.iter()
                .flat_map(|message| parser.message(message).facts)
                .collect()
        };
        let hook = |ms: i64| {
            json!({"hook_event_name":"PostToolUse","tool_name":"clocksleep",
                "tool_input":{"duration_ms":ms},"tool_use_id":CALL})
        };
        enum Told {
            Hook(Value),
            Facts(Vec<Fact>),
        }
        use Told::{Facts, Hook};
        let table = [
            ("the hook", vec![Hook(hook(30_000))], json!(30)),
            ("a short one", vec![Hook(hook(1_500))], json!(1.5)),
            ("a long one", vec![Hook(hook(600_000))], json!(600)),
            ("the rollout", vec![Facts(rollout(TOOK))], json!(30)),
            (
                "the hook, then the rollout with the real time",
                vec![Hook(hook(30_000)), Facts(rollout("1797935386651"))],
                json!(42),
            ),
            (
                "the rollout with the real time, then the hook",
                vec![Facts(rollout("1797935386651")), Hook(hook(30_000))],
                json!(42),
            ),
            (
                "the stream while it waits",
                vec![Facts(stream(None))],
                json!(30),
            ),
            (
                "the stream when it was cut short",
                vec![Facts(stream(Some(1_012_000))), Hook(hook(30_000))],
                json!(12),
            ),
        ];
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::memory().unwrap();
        for (number, (what, told, seconds)) in table.into_iter().enumerate() {
            let agent = format!("agent-{number}");
            let session = j
                .driven_create(&crate::session::DrivenSession {
                    cwd: dir.path(),
                    actor: "codex",
                    agent_session: Some(&agent),
                    title: String::new(),
                    model: None,
                    process: Value::Null,
                    run: None,
                    at: 1_000,
                })
                .unwrap();
            for told in told {
                match told {
                    Facts(facts) => j.driven_facts(session, 2_000, &facts).unwrap(),
                    Hook(mut payload) => {
                        payload["session_id"] = json!(agent);
                        let doc = SpoolDoc {
                            v: 1,
                            source: "codex".to_owned(),
                            phase: "post".to_owned(),
                            at: 3_000,
                            cwd: dir.path().to_string_lossy().into_owned(),
                            pid: 0,
                            payload,
                            files: Vec::new(),
                        };
                        j.ingest_document(&doc, None).unwrap();
                    }
                }
            }
            let rows: Vec<(String, String, Option<String>)> = j
                .db()
                .prepare(
                    "SELECT kind, summary, summary_code FROM events
                     WHERE session=?1 AND kind<>'session' ORDER BY id",
                )
                .unwrap()
                .query_map([session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            let [(kind, text, Some(code))] = rows.as_slice() else {
                panic!("{what}: one row with a code: {rows:?}");
            };
            assert_eq!(kind, "tool", "{what}");
            assert_eq!(text, &format!("Waited {seconds} s"), "{what}");
            let code: Value = serde_json::from_str(code).unwrap();
            assert_eq!(code["code"], "summary.tool.waited", "{what}");
            assert_eq!(code["args"], json!({"seconds": seconds}), "{what}");
        }
    }
}
