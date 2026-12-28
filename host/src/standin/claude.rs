//! The Claude Code stand-in: stream-json in and out (docs/extension.md section 7.2), the
//! interrupt control request, `--permission-prompt-tool` through the MCP server of
//! `--mcp-config`, and the hooks of `--settings`.
use super::mcp::Mcp;
use super::{
    Done, Input, Io, Scenario, fill, iso, now_ms, random_id, raw, run_hooks, templates as t,
};
use serde_json::{Value, json};
use similar::TextDiff;
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// A tool_result the recordings do not show for a failed command: the shape of a declined call
/// with the meta of an accepted one.
const RESULT_FAILED: &str = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"{{content}}","is_error":true,"tool_use_id":"{{call}}"}]},"parent_tool_use_id":null,"session_id":"{{session}}","uuid":"{{uuid}}","timestamp":"{{timestamp}}","tool_use_result":"{{error}}","tool_result_meta":[{"id":"{{call}}","permission_decision":{"decision":"accept","source":"user_temporary"}}]}"#;

/// The result of a call that was stopped while its request waited (Claude Code 2.1.349): the words of
/// `C_INTERRUPTED_TOOL` without the correction after them, and no `tool_result_meta`.
const RESULT_NEVER_ALLOWED: &str = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.","is_error":true,"tool_use_id":"{{call}}"}]},"parent_tool_use_id":null,"session_id":"{{session}}","uuid":"{{uuid}}","timestamp":"{{timestamp}}","tool_use_result":"User rejected tool use"}"#;

/// How a call of the MCP server ended.
enum Called {
    /// The first text of the answer and its whole content, or why there is none.
    Answer(Result<(String, Value), String>),
    Interrupt(Value),
    End,
}

/// What a wait ended with.
enum Watched {
    /// The command ended (`None`: the time ran out with no command).
    Done(Option<Done>),
    Interrupt(Value),
    End,
}

/// What ended a turn early.
enum Stop {
    /// An interrupt: the rest of the turn is skipped.
    Interrupted,
    /// stdin ended: the stand-in exits.
    End,
}

/// The structured unified patch in Claude Code's Write update result. Each hunk has the
/// original and updated line ranges and up to four unchanged context lines on either side.
fn structured_patch(original: &str, updated: &str) -> Value {
    let diff = TextDiff::from_lines(original, updated);
    let hunks: Vec<Value> = diff
        .grouped_ops(4)
        .into_iter()
        .map(|ops| {
            let first = ops.first().expect("non-empty hunk");
            let last = ops.last().expect("non-empty hunk");
            let old_start = first.old_range().start;
            let new_start = first.new_range().start;
            let mut lines = Vec::new();
            for op in &ops {
                for change in diff.iter_changes(op) {
                    let line = change.value();
                    lines.push(format!("{}{}", change.tag(), line.trim_end_matches('\n')));
                    if !line.ends_with('\n') {
                        lines.push("\\ No newline at end of file".to_owned());
                    }
                }
            }
            json!({"oldStart": old_start + 1, "oldLines": last.old_range().end - old_start,
               "newStart": new_start + 1, "newLines": last.new_range().end - new_start,
               "lines": lines})
        })
        .collect();
    json!(hunks)
}

struct Agent {
    io: Io,
    scenario: Scenario,
    session: String,
    cwd: PathBuf,
    model: String,
    mcp_config: Option<Value>,
    mcp: Option<Mcp>,
    hooks: Value,
    turn: bool,
    started: bool,
    approval: Option<Value>,
    /// `permission_denials` entries, as JSON text in the recorded key order.
    denials: Vec<String>,
    last_text: String,
    /// `apiKeySource` of `system/init`: `none` is the subscription login.
    api_key_source: String,
    /// The last result line: its running totals go on in the next one.
    told: Option<Value>,
}

/// The result line `text` with the running totals of the one `before` it added to its own. Only
/// numbers change: the keys stay as they were recorded.
fn go_on(text: &str, before: &Value) -> String {
    let line: Value = serde_json::from_str(text).expect("a recorded result line");
    let mut text = text.to_owned();
    let mut put = |path: &[&str], value: Value| {
        let mut at = 0;
        for key in path {
            let key = format!("\"{key}\":");
            at += text[at..].find(&key).expect("a recorded key") + key.len();
        }
        let end = at + text[at..].find([',', '}']).expect("the end of a number");
        text.replace_range(at..end, &value.to_string());
    };
    let sum = |a: &Value, b: &Value| match (a.as_i64(), b.as_i64()) {
        (Some(a), Some(b)) => json!(a + b),
        _ => json!(a.as_f64().unwrap_or(0.0) + b.as_f64().unwrap_or(0.0)),
    };
    let index = before["result_index"].as_i64().unwrap_or(0) + 1;
    put(&["result_index"], json!(index));
    put(
        &["total_cost_usd"],
        sum(&line["total_cost_usd"], &before["total_cost_usd"]),
    );
    for (model, used) in line["modelUsage"].as_object().into_iter().flatten() {
        for (key, count) in used.as_object().into_iter().flatten() {
            let more = &before["modelUsage"][model][key];
            let window = key == "contextWindow" || key == "maxOutputTokens";
            if count.is_number() && more.is_number() && !window {
                put(&["modelUsage", model, key], sum(count, more));
            }
        }
    }
    text
}

fn is_interrupt(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("control_request")
        && value
            .get("request")
            .and_then(|r| r.get("subtype"))
            .and_then(Value::as_str)
            == Some("interrupt")
}

fn is_user(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("user")
}

fn user_text(value: &Value) -> String {
    match value.get("message").and_then(|m| m.get("content")) {
        Some(Value::String(text)) => text.clone(),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

impl Agent {
    fn base(&self) -> Vec<(&'static str, Value)> {
        let at = now_ms();
        vec![
            ("session", json!(self.session)),
            ("uuid", json!(uuid::Uuid::new_v4().to_string())),
            ("timestamp", json!(iso(at))),
            ("model", json!(self.model)),
            ("cwd", json!(self.cwd.to_string_lossy())),
        ]
    }

    /// Prints a recorded line; the values given win over the session's own.
    fn emit(&self, template: &str, values: &[(&str, Value)]) {
        let mut ordered: Vec<(&str, Value)> = values.to_vec();
        ordered.extend(self.base());
        self.io.emit(&fill(template, &ordered));
    }

    /// Prints a result line. `modelUsage` and `total_cost_usd` count since the process began, as
    /// Claude Code's do: the first is as recorded, each later one adds the recorded turn.
    fn emit_result(&mut self, template: &str, values: &[(&str, Value)]) {
        let mut ordered: Vec<(&str, Value)> = values.to_vec();
        ordered.extend(self.base());
        let mut text = fill(template, &ordered);
        if let Some(before) = &self.told {
            text = go_on(&text, before);
        }
        self.told = serde_json::from_str(&text).ok();
        self.io.emit(&text);
    }

    /// The hooks of one event: from `--settings` and from the workspace's
    /// `.claude/settings.local.json` (when the person connected Claude Code too).
    fn hooks_of(&self, event: &str, tool: Option<&str>) -> Vec<Value> {
        let mut found = Vec::new();
        let local = std::fs::read_to_string(self.cwd.join(".claude/settings.local.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.get("hooks").cloned());
        for source in [Some(self.hooks.clone()), local].into_iter().flatten() {
            for group in source
                .get(event)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                let matcher = group.get("matcher").and_then(Value::as_str).unwrap_or("*");
                if tool.is_some()
                    && matcher != "*"
                    && !tool.is_some_and(|t| matcher.split('|').any(|m| m == t))
                {
                    continue;
                }
                found.extend(
                    group
                        .get("hooks")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default(),
                );
            }
        }
        found
    }

    /// Runs the hooks of an event when the scenario asks for hooks; returns what they printed.
    fn hook(&self, event: &str, tool: Option<&str>, fields: Value) -> Vec<String> {
        if !self.scenario.hooks {
            return Vec::new();
        }
        let mut payload = json!({
            "session_id": self.session,
            "transcript_path": "",
            "cwd": self.cwd.to_string_lossy(),
            "permission_mode": "default",
            "hook_event_name": event,
        });
        if let (Some(map), Some(extra)) = (payload.as_object_mut(), fields.as_object()) {
            for (k, v) in extra {
                map.insert(k.clone(), v.clone());
            }
        }
        run_hooks(&self.io, &self.hooks_of(event, tool), &payload, &self.cwd)
    }

    /// Answers an interrupt: the control response, then (during a turn) the interrupted lines
    /// and the `error_during_execution` result.
    /// `call` is the call it stopped, with the template of its result.
    fn interrupted(&mut self, request: &Value, call: Option<(&str, &str)>) {
        let id = request.get("request_id").cloned().unwrap_or(json!(""));
        self.io.emit(&fill(t::C_CONTROL, &[("request", id)]));
        if !self.turn {
            return;
        }
        if let Some((call, result)) = call {
            self.emit(result, &[("call", json!(call))]);
            self.emit(
                t::C_INTERRUPTED_USER,
                &[("text", json!("[Request interrupted by user for tool use]"))],
            );
        } else {
            self.emit(
                t::C_INTERRUPTED_USER,
                &[("text", json!("[Request interrupted by user]"))],
            );
        }
        self.emit_result(t::C_ERROR, &[]);
        self.turn = false;
    }

    /// Starts a turn for a user line: hooks, then `system/init`.
    fn begin(&mut self, line: &Value) {
        if !self.started {
            self.started = true;
            self.hook("SessionStart", None, json!({"source": "startup"}));
        }
        self.hook("UserPromptSubmit", None, json!({"prompt": user_text(line)}));
        let mut values: Vec<(&str, Value)> = Vec::new();
        values.extend(self.base());
        let init = fill(t::C_INIT, &values).replacen(
            r#""apiKeySource":"none""#,
            &format!(r#""apiKeySource":{}"#, json!(self.api_key_source)),
            1,
        );
        self.io.emit(&init);
        self.turn = true;
        self.denials.clear();
        self.last_text.clear();
    }

    /// Ends the turn with a result.
    fn end(&mut self, text: Option<&str>) {
        if !self.turn {
            return;
        }
        let text = text.map_or_else(|| self.last_text.clone(), str::to_owned);
        if !text.is_empty() && text != self.last_text {
            self.text(&text);
        }
        self.hook(
            "Stop",
            None,
            json!({"stop_hook_active": false, "last_assistant_message": text}),
        );
        self.emit_result(
            t::C_SUCCESS,
            &[
                ("result", json!(text)),
                ("denials", raw(format!("[{}]", self.denials.join(",")))),
            ],
        );
        self.turn = false;
    }

    fn text(&mut self, text: &str) {
        self.written(&[text], 0);
    }

    /// A message whose text comes in `pieces`, `ms` apart.
    fn written(&mut self, pieces: &[&str], ms: u64) {
        let message = random_id("msg_", 24);
        for piece in pieces {
            self.emit(
                t::C_DELTA,
                &[("text", json!(piece)), ("message", json!(message))],
            );
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
        let text = &pieces.concat();
        self.emit(
            t::C_TEXT,
            &[
                ("text", json!(text)),
                ("message", json!(message)),
                ("request", json!(random_id("req_", 24))),
            ],
        );
        self.last_text = text.to_owned();
    }

    /// Waits for a user line (queued first), answering interrupts; `None` when stdin ended.
    fn next_user(&mut self) -> Option<Value> {
        loop {
            if let Some(at) = self.io.queued.iter().position(is_user) {
                return self.io.queued.remove(at);
            }
            if let Some(at) = self.io.queued.iter().position(is_interrupt) {
                let request = self.io.queued.remove(at).unwrap_or_default();
                self.interrupted(&request, None);
                continue;
            }
            match self.io.next(Duration::from_secs(3600)) {
                None => {}
                Some(Input::End) => return None,
                Some(Input::Line(value)) => self.io.queued.push_back(value),
            }
        }
    }

    /// Waits for the running command, or until `deadline` when none runs; user lines are queued
    /// and an interrupt ends the wait (and the command).
    fn watch(&mut self, deadline: Option<Instant>) -> Watched {
        loop {
            match deadline {
                None => {
                    if let Some(done) = self.io.poll_command() {
                        return Watched::Done(Some(done));
                    }
                }
                Some(deadline) if Instant::now() >= deadline => return Watched::Done(None),
                Some(_) => {}
            }
            match self.io.next(Duration::from_millis(20)) {
                None => {}
                Some(Input::End) => {
                    self.io.kill_command();
                    return Watched::End;
                }
                Some(Input::Line(value)) if is_interrupt(&value) => {
                    self.io.kill_command();
                    return Watched::Interrupt(value);
                }
                Some(Input::Line(value)) => self.io.queued.push_back(value),
            }
        }
    }

    /// An interrupt that arrived while a step did not watch: handled now.
    fn pending_interrupt(&mut self) -> Option<Stop> {
        let at = self.io.queued.iter().position(is_interrupt)?;
        let request = self.io.queued.remove(at).unwrap_or_default();
        let during = self.turn;
        self.interrupted(&request, None);
        during.then_some(Stop::Interrupted)
    }

    /// One tool call: `tool_use`, the pre-tool hooks, the approval, the action, `tool_result`,
    /// the post-tool hooks.
    fn tool(
        &mut self,
        name: &str,
        input: Value,
        act: impl FnOnce(&mut Agent, &str) -> Result<Value, Stop>,
    ) -> Result<(), Stop> {
        let call = random_id("toolu_01", 22);
        self.emit(
            t::C_TOOL,
            &[
                ("call", json!(call)),
                ("name", json!(name)),
                ("input", raw(show(&input))),
                ("message", json!(random_id("msg_", 24))),
                ("request", json!(random_id("req_", 24))),
            ],
        );
        let fields = json!({"tool_name": name, "tool_input": plain(&input), "tool_use_id": call});
        for printed in self.hook("PreToolUse", Some(name), fields.clone()) {
            let decision = serde_json::from_str::<Value>(printed.trim()).ok();
            let output = decision.as_ref().and_then(|d| d.get("hookSpecificOutput"));
            if output
                .and_then(|o| o.get("permissionDecision"))
                .and_then(Value::as_str)
                == Some("deny")
            {
                let reason = output
                    .and_then(|o| o.get("permissionDecisionReason"))
                    .and_then(Value::as_str)
                    .unwrap_or("Denied by a hook.")
                    .to_owned();
                self.deny(&call, name, &input, &reason);
                return Ok(());
            }
        }
        if let Some(approval) = self.approval.take() {
            let tool_name = approval
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or(name)
                .to_owned();
            let asked = approval
                .get("input")
                .map_or_else(|| show(&input), Value::to_string);
            // The recorded key order of `request_approval`'s arguments.
            let arguments = raw(format!(
                r#"{{"tool_name":{},"input":{asked},"tool_use_id":{}}}"#,
                json!(tool_name),
                json!(call)
            ));
            let answer = match self.mcp_call("request_approval", &arguments, &call) {
                Called::Answer(answer) => answer,
                Called::Interrupt(request) => {
                    self.interrupted(&request, Some((&call, RESULT_NEVER_ALLOWED)));
                    return Err(Stop::Interrupted);
                }
                Called::End => return Err(Stop::End),
            };
            let allowed = match &answer {
                Ok((text, _)) => serde_json::from_str::<Value>(text)
                    .ok()
                    .filter(|v| v.get("behavior").and_then(Value::as_str) == Some("allow"))
                    .is_some(),
                Err(_) => false,
            };
            if !allowed {
                let message = match answer {
                    Ok((text, _)) => serde_json::from_str::<Value>(&text)
                        .ok()
                        .and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_owned))
                        .unwrap_or(text),
                    Err(reason) => reason,
                };
                self.io
                    .log("note", &json!({"denied": name, "message": message}));
                self.deny(&call, name, &input, &message);
                return Ok(());
            }
        }
        let result = act(self, &call)?;
        self.hook(
            "PostToolUse",
            Some(name),
            json!({"tool_name": name, "tool_input": plain(&input), "tool_use_id": call, "tool_response": plain(&result)}),
        );
        Ok(())
    }

    fn deny(&mut self, call: &str, name: &str, input: &Value, message: &str) {
        self.emit(
            t::C_RESULT_DENIED,
            &[
                ("call", json!(call)),
                ("content", json!(message)),
                ("error", json!(format!("Error: {message}"))),
            ],
        );
        self.denials.push(format!(
            r#"{{"tool_name":{},"tool_use_id":{},"tool_input":{}}}"#,
            json!(name),
            json!(call),
            show(input)
        ));
    }

    /// Calls LEMON's MCP server and waits for the answer. The input is read meanwhile, as in
    /// `watch`: an interrupt ends the wait, and the server hears that the call is cancelled.
    fn mcp_call(&mut self, name: &str, arguments: &Value, call: &str) -> Called {
        if self.mcp.is_none() {
            let Some(config) = self.mcp_config.clone() else {
                return Called::Answer(Err("No MCP server was configured.".to_owned()));
            };
            self.mcp = Mcp::start(&config["mcpServers"]["lemonade"], &self.cwd, true).ok();
        }
        let Some(mcp) = self.mcp.as_mut() else {
            let missing = "LEMON tools are not available in this conversation.";
            return Called::Answer(Err(missing.to_owned()));
        };
        let deadline = Instant::now() + mcp.tool_timeout;
        let mut sent = mcp.claude_call(name, arguments, call);
        loop {
            let answer = match &sent {
                Ok(id) => mcp.poll(*id),
                Err(reason) => Some(Err(reason.clone())),
            };
            match answer {
                Some(Ok(answer)) => {
                    let content = answer.get("content").cloned().unwrap_or(json!([]));
                    let text = content[0]["text"].as_str().unwrap_or("").to_owned();
                    return Called::Answer(Ok((text, content)));
                }
                Some(Err(reason)) => {
                    self.mcp = None;
                    return Called::Answer(Err(reason));
                }
                None if Instant::now() >= deadline => {
                    sent = Err("timed out waiting on channel".to_owned());
                }
                None => match self.io.next(Duration::from_millis(20)) {
                    None => {}
                    Some(Input::End) => return Called::End,
                    Some(Input::Line(value)) if is_interrupt(&value) => {
                        if let Ok(id) = sent {
                            mcp.cancel(id);
                        }
                        return Called::Interrupt(value);
                    }
                    Some(Input::Line(value)) => self.io.queued.push_back(value),
                },
            }
        }
    }

    fn write_file(&mut self, path: &str, text: &str) -> Result<(), Stop> {
        let absolute = if Path::new(path).is_absolute() {
            PathBuf::from(path)
        } else {
            self.cwd.join(path)
        };
        let shown = absolute.to_string_lossy().into_owned();
        let input = raw(format!(
            r#"{{"file_path":{},"content":{}}}"#,
            json!(shown),
            json!(text)
        ));
        let text = text.to_owned();
        self.tool("Write", input, move |agent, call| {
            let original = std::fs::read_to_string(&absolute).ok();
            if let Some(parent) = absolute.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(&absolute, &text);
            let patch = original.as_ref().map_or(json!([]), |before| structured_patch(before, &text));
            let kind = if original.is_some() { "update" } else { "create" };
            let content = if original.is_some() {
                format!("The file {shown} has been updated successfully. (file state is current in your context — no need to Read it back)")
            } else {
                format!("File created successfully at: {shown} (file state is current in your context — no need to Read it back)")
            };
            let result = raw(format!(
                r#"{{"type":{},"filePath":{},"content":{},"structuredPatch":{},"originalFile":{},"userModified":false}}"#,
                json!(kind),
                json!(shown),
                json!(text),
                patch,
                json!(original),
            ));
            agent.emit(
                t::C_RESULT_WRITE,
                &[
                    ("call", json!(call)),
                    ("content", json!(content)),
                    ("result", result.clone()),
                ],
            );
            Ok(result)
        })
    }

    fn run(&mut self, command: &str) -> Result<(), Stop> {
        let input = json!({"command": command, "description": "Run a command"});
        let command = command.to_owned();
        self.tool("Bash", input, move |agent, call| {
            let cwd = agent.cwd.clone();
            let ran = match agent.io.start_command(&command, &cwd) {
                Ok(()) => agent.watch(None),
                Err(error) => Watched::Done(Some(Done { exit: 127, output: format!("sh: {error}"), ms: 0 })),
            };
            match ran {
                Watched::Done(Some(Done { exit: 0, output, .. })) => {
                    let result = raw(format!(
                        r#"{{"stdout":{},"stderr":"","interrupted":false,"isImage":false}}"#,
                        json!(output.trim_end())
                    ));
                    agent.emit(
                        t::C_RESULT_WRITE,
                        &[("call", json!(call)), ("content", json!(output.trim_end())), ("result", result.clone())],
                    );
                    Ok(result)
                }
                Watched::Done(done) => {
                    let Done { exit, output, .. } = done.unwrap_or(Done { exit: 1, output: String::new(), ms: 0 });
                    let text = format!("Exit code {exit}\n{}", output.trim_end());
                    agent.emit(
                        RESULT_FAILED,
                        &[("call", json!(call)), ("content", json!(text)), ("error", json!(format!("Error: {text}")))],
                    );
                    Ok(json!({"stdout": output, "stderr": "", "interrupted": false, "isImage": false}))
                }
                Watched::Interrupt(request) => {
                    agent.interrupted(&request, Some((call, t::C_INTERRUPTED_TOOL)));
                    Err(Stop::Interrupted)
                }
                Watched::End => Err(Stop::End),
            }
        })
    }

    /// A `Read` of a file, named as Claude Code names it: with its absolute path.
    fn read_file(&mut self, path: &str) -> Result<(), Stop> {
        let absolute = self.cwd.join(path);
        let input = json!({"file_path": absolute.to_string_lossy()});
        self.tool("Read", input, move |agent, call| {
            let text = std::fs::read_to_string(&absolute).unwrap_or_default();
            let result = json!({"type": "text", "file": {"content": text}});
            agent.emit(
                t::C_RESULT_WRITE,
                &[
                    ("call", json!(call)),
                    ("content", json!(text)),
                    ("result", result.clone()),
                ],
            );
            Ok(result)
        })
    }

    fn mcp_step(&mut self, step: &Value) -> Result<(), Stop> {
        let tool = step
            .get("tool")
            .and_then(Value::as_str)
            .unwrap_or("report_step")
            .to_owned();
        let arguments = step.get("arguments").cloned().unwrap_or(json!({}));
        let name = format!("mcp__lemonade__{tool}");
        self.tool(&name, arguments.clone(), move |agent, call| {
            let content = match agent.mcp_call(&tool, &arguments, call) {
                Called::Answer(Ok((_, content))) => content,
                Called::Answer(Err(reason)) => json!([{"type": "text", "text": reason}]),
                Called::Interrupt(request) => {
                    agent.interrupted(&request, Some((call, t::C_INTERRUPTED_TOOL)));
                    return Err(Stop::Interrupted);
                }
                Called::End => return Err(Stop::End),
            };
            agent.emit(
                t::C_RESULT_TEXT,
                &[("call", json!(call)), ("content", content.clone())],
            );
            Ok(content)
        })
    }

    /// Plays one step; `Err` stops the turn.
    fn step(&mut self, step: &Value) -> Result<(), Stop> {
        if let Some(stop) = self.pending_interrupt() {
            return Err(stop);
        }
        if let Some(expect) = step.get("expect").and_then(Value::as_str) {
            if expect == "user" {
                self.end(None);
            }
            let line = self.next_user().ok_or(Stop::End)?;
            if expect == "user" || !self.turn {
                self.begin(&line);
            }
            return Ok(());
        }
        if !self.turn
            && (step.get("write").is_some()
                || step.get("run").is_some()
                || step.get("read").is_some()
                || step.get("text").is_some()
                || step.get("writing").is_some()
                || step.get("mcp").is_some())
        {
            // A step of a turn that was interrupted or never began.
            return Ok(());
        }
        if let Some((pieces, ms)) = super::pieces(step) {
            self.written(&pieces, ms);
        } else if let Some(text) = step.get("text").and_then(Value::as_str) {
            self.text(text);
        } else if let Some(text) = step.get("result") {
            self.end(text.as_str());
        } else if let Some(write) = step.get("write") {
            let path = write
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("out.txt")
                .to_owned();
            let text = write
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            self.write_file(&path, &text)?;
        } else if let Some(command) = step.get("run").and_then(Value::as_str) {
            self.run(command)?;
        } else if let Some(path) = step.get("read").and_then(Value::as_str) {
            self.read_file(path)?;
        } else if let Some(approve) = step.get("approve") {
            self.approval = Some(approve.clone());
        } else if let Some(kind) = step.get("billing").and_then(Value::as_str) {
            // The login of the stand-in: a subscription (no API key) or an API key.
            let source = if kind == "api" {
                "ANTHROPIC_API_KEY"
            } else {
                "none"
            };
            source.clone_into(&mut self.api_key_source);
        } else if let Some(mcp) = step.get("mcp") {
            self.mcp_step(mcp)?;
        } else if let Some(ms) = step.get("sleep").and_then(Value::as_u64) {
            match self.watch(Some(Instant::now() + Duration::from_millis(ms))) {
                Watched::Done(_) => {}
                Watched::Interrupt(request) => {
                    let during = self.turn;
                    self.interrupted(&request, None);
                    if during {
                        return Err(Stop::Interrupted);
                    }
                }
                Watched::End => return Err(Stop::End),
            }
        } else if let Some(code) = step.get("exit").and_then(Value::as_i64) {
            self.mcp = None;
            self.io.exit(i32::try_from(code).unwrap_or(1));
        } else if let Some(line) = step.get("emit") {
            let text = match line {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            let text = text
                .replace("{{session}}", &self.session)
                .replace("{{cwd}}", &in_json(&self.cwd));
            self.io.emit(&text);
        }
        Ok(())
    }
}

/// A path as it stands inside a JSON string, without the quotes: Windows parts its folders with a
/// character that JSON escapes.
pub(super) fn in_json(path: &Path) -> String {
    let text = Value::from(path.to_string_lossy()).to_string();
    text[1..text.len() - 1].to_owned()
}

/// JSON text of a value that may be raw (see `raw`).
fn show(value: &Value) -> String {
    fill(r#""{{v}}""#, &[("v", value.clone())])
}

/// A value without the raw marker, for hook payloads.
fn plain(value: &Value) -> Value {
    serde_json::from_str(&show(value)).unwrap_or(Value::Null)
}

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|at| args.get(at + 1))
        .cloned()
}

pub fn run(io: Io, args: &[String], scenario: Scenario) -> i32 {
    if args.first().map(String::as_str) == Some("--version") {
        println!("2.1.358 (Claude Code)");
        return 0;
    }
    if args.first().map(String::as_str) == Some("auth") {
        // `claude auth status --json` (section 7.6).
        let answer = json!({"loggedIn": scenario.login, "authMethod": if scenario.login { "claude.ai" } else { "none" }, "apiProvider": "firstParty"});
        println!("{answer}");
        io.log("exit", &json!(0));
        return 0;
    }
    if !args.iter().any(|a| a == "-p") {
        eprintln!("stand-in claude: only -p with stream-json is played");
        return 2;
    }
    let session = flag(args, "--session-id")
        .or_else(|| flag(args, "--resume"))
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let settings = flag(args, "--settings").and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let mut agent = Agent {
        io,
        scenario,
        session,
        cwd: std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")),
        model: flag(args, "--model").unwrap_or_else(|| "claude-haiku-5-5".to_owned()),
        mcp_config: flag(args, "--mcp-config").and_then(|s| serde_json::from_str(&s).ok()),
        mcp: None,
        hooks: settings
            .and_then(|s| s.get("hooks").cloned())
            .unwrap_or(json!({})),
        turn: false,
        started: false,
        approval: None,
        denials: Vec::new(),
        last_text: String::new(),
        api_key_source: "none".to_owned(),
        told: None,
    };
    let steps = agent.scenario.steps.clone();
    let mut at = 0;
    while at < steps.len() {
        match agent.step(&steps[at]) {
            Ok(()) => at += 1,
            Err(Stop::End) => {
                agent.mcp = None;
                agent.io.exit(0)
            }
            Err(Stop::Interrupted) => {
                // The rest of the turn is skipped: on to the next message.
                at += 1;
                while at < steps.len()
                    && steps[at].get("expect").and_then(Value::as_str) != Some("user")
                {
                    at += 1;
                }
            }
        }
    }
    agent.end(None);
    // Out of steps: every further message gets a short turn, until stdin ends.
    while let Some(line) = agent.next_user() {
        agent.begin(&line);
        agent.end(Some("Done."));
    }
    agent.mcp = None;
    agent.io.exit(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_of_either_system_is_filled_into_json() {
        for folder in ["/home/a b/repo", r"C:\Users\a b\repo"] {
            let line = r#"{"path":"{{cwd}}/a.js"}"#.replace("{{cwd}}", &in_json(Path::new(folder)));
            let read: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(read["path"], format!("{folder}/a.js"));
        }
    }
}
