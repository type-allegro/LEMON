//! The Codex stand-in: `codex login status` and `codex app-server` over stdio JSON-RPC
//! (docs/extension.md section 7.3), with the recorded lines of `templates.rs`, the approval server
//! requests, the elicitation of an MCP tool call and the user hooks of `$CODEX_HOME/hooks.json`.
use super::claude::in_json;
use super::mcp::Mcp;
use super::{Done, Input, Io, Scenario, fill, now_ms, random_id, raw, run_hooks, templates as t};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// An `mcpToolCall` item; the recordings show none, so this follows the generated schema.
const MCP_ITEM_STARTED: &str = r#"{"method":"item/started","params":{"item":{"type":"mcpToolCall","id":"{{item}}","server":"{{server}}","tool":"{{tool}}","status":"inProgress","arguments":"{{arguments}}","result":null,"error":null,"durationMs":null,"startedAtMs":"{{ms}}","completedAtMs":null},"threadId":"{{thread}}","turnId":"{{turn}}","startedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}"#;
const MCP_ITEM_COMPLETED: &str = r#"{"method":"item/completed","params":{"item":{"type":"mcpToolCall","id":"{{item}}","server":"{{server}}","tool":"{{tool}}","status":"{{status}}","arguments":"{{arguments}}","result":"{{result}}","error":"{{error}}","durationMs":"{{duration}}","startedAtMs":"{{ms}}","completedAtMs":"{{ms}}"},"threadId":"{{thread}}","turnId":"{{turn}}","contentTokenCount":null,"completedAtMs":"{{ms}}"},"emittedAtMs":"{{ms}}"}"#;
/// The elicitation Codex sends before an MCP tool call (EX5); the recordings do not show its
/// params, so their names follow the generated schema.
const ELICITATION: &str = r#"{"method":"mcpServer/elicitation/request","id":"{{id}}","params":{"threadId":"{{thread}}","turnId":"{{turn}}","serverName":"{{server}}","mode":"form","message":"{{message}}","requestedSchema":{"type":"object","properties":{}},"_meta":{"codex_approval_kind":"mcp_tool_call","persist":["session","always"],"tool_name":"{{tool}}","tool_params":"{{arguments}}"}}}"#;
const ERROR: &str = r#"{"id":"{{id}}","error":{"code":"{{code}}","message":"{{message}}"}}"#;

/// What a wait ended with.
enum Watched {
    /// The command ended (`None`: the time ran out with no command).
    Done(Option<Done>),
    /// The answer to a server request.
    Answer(Value),
    Interrupt,
    End,
}

/// What ended a turn early.
enum Stop {
    Interrupted,
    End,
}

struct Agent {
    io: Io,
    scenario: Scenario,
    cwd: PathBuf,
    thread: Option<String>,
    turn: Option<String>,
    turn_started: i64,
    model: String,
    next_request: i64,
    steers: usize,
    starts: Vec<Value>,
    approval: Option<Value>,
    last_text: String,
    /// The final answer item as JSON text in the recorded key order.
    final_item: Option<String>,
    started_hooks: bool,
    /// `account/read`'s `account.type`: `chatgpt` (a subscription) or `apiKey`.
    account: String,
    /// The thread's running totals as Codex reports them: input (cached included), cached input,
    /// output and reasoning output tokens.
    totals: [i64; 4],
    /// A `usage` step already reported this turn's tokens.
    usage_sent: bool,
    /// Requests that wait for the answer a `silent` or `refuse` step holds back.
    late: Vec<(Instant, Value)>,
    /// A configured server stays in this map even when starting it failed.
    mcp_servers: BTreeMap<String, Result<Mcp, String>>,
}

/// What one default turn adds to the thread's totals: input (cached included), cached input,
/// output and reasoning output tokens.
const TURN_TOKENS: [i64; 4] = [1000, 400, 50, 10];

fn method(value: &Value) -> Option<&str> {
    value.get("method").and_then(Value::as_str)
}

fn input_text(params: &Value) -> String {
    params
        .get("input")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|i| i.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

/// Whether the answer to an approval or elicitation allows the call.
fn allows(answer: &Value) -> bool {
    let Some(result) = answer.get("result") else {
        return false;
    };
    if let Some(action) = result.get("action").and_then(Value::as_str) {
        return action == "accept";
    }
    match result.get("decision") {
        Some(Value::String(decision)) => matches!(
            decision.as_str(),
            "accept" | "acceptForSession" | "approved" | "approved_for_session"
        ),
        Some(Value::Object(map)) => map.keys().any(|k| k.starts_with("accept")),
        _ => false,
    }
}

impl Agent {
    fn ids(&self) -> Vec<(&'static str, Value)> {
        let now = now_ms();
        vec![
            ("thread", json!(self.thread.clone().unwrap_or_default())),
            ("turn", json!(self.turn.clone().unwrap_or_default())),
            ("cwd", json!(self.cwd.to_string_lossy())),
            ("model", json!(self.model)),
            ("ms", json!(now)),
            ("s", json!(now / 1000)),
        ]
    }

    fn emit(&self, template: &str, values: &[(&str, Value)]) {
        let mut ordered: Vec<(&str, Value)> = values.to_vec();
        ordered.extend(self.ids());
        self.io.emit(&fill(template, &ordered));
    }

    fn error(&self, id: &Value, code: i64, message: &str) {
        self.io.emit(&fill(
            ERROR,
            &[
                ("id", id.clone()),
                ("code", json!(code)),
                ("message", json!(message)),
            ],
        ));
    }

    /// The hooks of one event from `$CODEX_HOME/hooks.json`.
    fn hook(&self, event: &str, fields: Value) -> Vec<String> {
        if !self.scenario.hooks {
            return Vec::new();
        }
        let file = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".codex")))
            .map(|d| d.join("hooks.json"));
        let hooks = file
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v.get("hooks").and_then(|h| h.get(event)).cloned())
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        let handlers: Vec<Value> = hooks
            .iter()
            .flat_map(|g| {
                g.get("hooks")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
            })
            .collect();
        let mut payload = json!({
            "session_id": self.thread,
            "turn_id": self.turn,
            "transcript_path": null,
            "cwd": self.cwd.to_string_lossy(),
            "hook_event_name": event,
            "model": self.model,
        });
        if let (Some(map), Some(extra)) = (payload.as_object_mut(), fields.as_object()) {
            for (k, v) in extra {
                map.insert(k.clone(), v.clone());
            }
        }
        run_hooks(&self.io, &handlers, &payload, &self.cwd)
    }

    fn denied_by_hook(printed: &[String]) -> bool {
        printed.iter().any(|p| {
            serde_json::from_str::<Value>(p.trim())
                .ok()
                .and_then(|v| {
                    v.get("hookSpecificOutput")
                        .and_then(|o| o.get("permissionDecision"))
                        .and_then(Value::as_str)
                        .map(|d| d == "deny")
                })
                .unwrap_or(false)
        })
    }

    fn thread_result(&mut self, id: &Value, thread: String) {
        self.thread = Some(thread);
        let path = format!(
            "{}/sessions/rollout-{}.jsonl",
            std::env::var("CODEX_HOME").unwrap_or_else(|_| "~/.codex".to_owned()),
            self.thread.clone().unwrap_or_default()
        );
        self.emit(t::X_THREAD, &[("id", id.clone()), ("path", json!(path))]);
        self.emit(t::X_THREAD_STARTED, &[("path", json!(path))]);
    }

    /// Whether a step says what becomes of this request, the first one of its method or the one after
    /// `after` others: a `silent` one holds back the answer, a `refuse` one gives an error in its
    /// place. With `ms` that comes later.
    fn held(&mut self, name: &str, request: &Value) -> bool {
        let of = |step: &Value, kind: &str| step.get(kind).and_then(Value::as_str) == Some(name);
        let steps = &mut self.scenario.steps;
        let Some(at) = (steps.iter()).position(|step| of(step, "silent") || of(step, "refuse"))
        else {
            return false;
        };
        if let Some(after) = steps[at]["after"].as_u64().filter(|after| *after > 0) {
            steps[at]["after"] = json!(after - 1);
            return false;
        }
        let step = std::mem::replace(&mut steps[at], Value::Null);
        let ms = step.get("ms").and_then(Value::as_u64);
        let mut request = request.clone();
        if of(&step, "refuse") {
            // A method nobody knows is refused.
            request["method"] = json!(format!("{name}/refused"));
        } else if ms.is_none() {
            return true;
        }
        let due = Instant::now() + Duration::from_millis(ms.unwrap_or(0));
        self.late.push((due, request));
        true
    }

    /// Start the stdio servers of `thread/start` and `thread/resume` and report their real startup results.
    /// The lemonServer scenario override still drives the tests of the header notice.
    fn start_mcp_servers(&mut self, params: &Value) {
        self.mcp_servers.clear();
        let Some(servers) = params
            .pointer("/config/mcp_servers")
            .and_then(Value::as_object)
        else {
            return;
        };
        let outcome = self
            .scenario
            .steps
            .iter()
            .find_map(|step| step.get("lemonServer").and_then(Value::as_str))
            .unwrap_or("ready");
        for (name, config) in servers {
            if name == "lemonade" && outcome == "none" {
                self.mcp_servers.insert(
                    name.clone(),
                    Err("the stand-in's lemonade server did not start".to_owned()),
                );
                continue;
            }
            self.mcp_status(name, "starting", Value::Null, Value::Null);
            let started = Instant::now();
            let server = if name == "lemonade" && outcome == "failed" {
                Err("the stand-in's lemonade server failed".to_owned())
            } else {
                Mcp::start(config, &self.cwd, false)
            };
            let duration = json!(started.elapsed().as_millis());
            match &server {
                Ok(_) => self.mcp_status(name, "ready", duration, Value::Null),
                Err(error) => self.mcp_status(name, "failed", duration, json!(error)),
            }
            self.mcp_servers.insert(name.clone(), server);
        }
    }

    fn mcp_status(&self, name: &str, status: &str, duration: Value, error: Value) {
        self.emit(
            t::X_MCP_STATUS,
            &[
                ("name", json!(name)),
                ("status", json!(status)),
                ("duration", duration),
                ("error", error),
            ],
        );
    }

    /// Answers a client message that needs no step: the handshake, threads, steering and
    /// errors. Returns an interrupt, a turn start or an answer for the caller.
    fn handle(&mut self, value: Value) -> Option<Watched> {
        let id = value.get("id").cloned();
        match (method(&value), id) {
            (None, Some(_)) => Some(Watched::Answer(value)),
            (Some(_), None) => None,
            (None, None) => None,
            (Some(name), Some(id)) => {
                if self.held(name, &value) {
                    return None;
                }
                let params = value.get("params").cloned().unwrap_or(json!({}));
                match name {
                    "initialize" => {
                        let home = std::env::var("CODEX_HOME").unwrap_or_default();
                        let agent = format!(
                            "lemonade/0.177.4 (stand-in; {}) LEMON",
                            std::env::consts::OS
                        );
                        self.emit(
                            t::X_INIT,
                            &[
                                ("id", id),
                                ("agent", json!(agent)),
                                ("codex_home", json!(home)),
                            ],
                        );
                    }
                    "thread/start" => {
                        if let Some(model) = params.get("model").and_then(Value::as_str) {
                            self.model = model.to_owned();
                        }
                        self.thread_result(&id, uuid::Uuid::new_v4().to_string());
                        self.start_mcp_servers(&params);
                    }
                    "thread/resume" => {
                        let thread = params
                            .get("threadId")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned();
                        self.thread_result(&id, thread);
                        self.start_mcp_servers(&params);
                    }
                    "turn/start" if self.turn.is_none() => {
                        self.starts.push(value);
                    }
                    // During a turn the message goes into it, as with codex-cli 0.180.0.
                    "turn/start" => {
                        self.emit(t::X_TURN, &[("id", id)]);
                        self.user_items(&input_text(&params));
                        self.steers += 1;
                    }
                    "turn/steer" => {
                        let expected = params.get("expectedTurnId").and_then(Value::as_str);
                        match &self.turn {
                            Some(turn) if expected == Some(turn.as_str()) => {
                                self.emit(t::X_STEER, &[("id", id)]);
                                self.user_items(&input_text(&params));
                                self.steers += 1;
                            }
                            Some(_) => self.error(
                                &id,
                                -32600,
                                "expectedTurnId does not match the active turn",
                            ),
                            None => self.error(&id, -32600, "no active turn to steer"),
                        }
                    }
                    "account/read" => {
                        let account = if self.account == "apiKey" {
                            json!({"type": "apiKey"})
                        } else {
                            json!({"type": "chatgpt", "email": "person@example.invalid", "planType": "plus"})
                        };
                        self.io.emit(
                            &json!({"id": id, "result": {"account": account, "requiresOpenaiAuth": false}})
                                .to_string(),
                        );
                    }
                    "turn/interrupt" => {
                        self.emit(t::X_INTERRUPT, &[("id", id)]);
                        if self.turn.is_some() {
                            return Some(Watched::Interrupt);
                        }
                    }
                    _ => self.error(&id, -32601, &format!("Method not found: {name}")),
                }
                None
            }
        }
    }

    fn user_items(&self, text: &str) {
        self.hook("UserPromptSubmit", json!({"prompt": text}));
        let item = uuid::Uuid::new_v4().to_string();
        self.emit(
            t::X_USER_STARTED,
            &[("item", json!(item)), ("text", json!(text))],
        );
        self.emit(
            t::X_USER_COMPLETED,
            &[("item", json!(item)), ("text", json!(text))],
        );
    }

    /// Waits for the running command, the answer to request `answer`, or `deadline`.
    fn watch(&mut self, deadline: Option<Instant>, answer: Option<i64>) -> Watched {
        loop {
            if let Some(at) = self.late.iter().position(|(due, _)| *due <= Instant::now()) {
                let (_, request) = self.late.remove(at);
                self.io.queued.push_back(request);
            }
            if deadline.is_none()
                && answer.is_none()
                && let Some(done) = self.io.poll_command()
            {
                return Watched::Done(Some(done));
            }
            if deadline.is_some_and(|d| Instant::now() >= d) {
                return Watched::Done(None);
            }
            let next = match self.io.queued.pop_front() {
                Some(value) => Some(Input::Line(value)),
                None => self.io.next(Duration::from_millis(20)),
            };
            match next {
                None => {}
                Some(Input::End) => {
                    self.io.kill_command();
                    return Watched::End;
                }
                Some(Input::Line(value)) => match self.handle(value) {
                    Some(Watched::Interrupt) => {
                        self.io.kill_command();
                        return Watched::Interrupt;
                    }
                    Some(Watched::Answer(reply))
                        if answer.is_some() && reply.get("id") == Some(&json!(answer)) =>
                    {
                        return Watched::Answer(reply);
                    }
                    _ => {}
                },
            }
        }
    }

    /// Starts a turn for a `turn/start`.
    fn begin(&mut self, start: &Value) {
        let id = start.get("id").cloned().unwrap_or(json!(0));
        let params = start.get("params").cloned().unwrap_or(json!({}));
        if let Some(model) = params.get("model").and_then(Value::as_str) {
            self.model = model.to_owned();
        }
        self.turn = Some(uuid::Uuid::new_v4().to_string());
        self.turn_started = now_ms();
        self.emit(t::X_TURN, &[("id", id)]);
        self.emit(t::X_ACTIVE, &[]);
        self.emit(t::X_TURN_STARTED, &[]);
        if !self.started_hooks {
            self.started_hooks = true;
            self.hook("SessionStart", json!({"source": "startup"}));
        }
        self.user_items(&input_text(&params));
        self.last_text.clear();
        self.final_item = None;
        self.usage_sent = false;
    }

    /// `thread/tokenUsage/updated`: the recorded line with these running totals and the tokens
    /// of the last model call (both as `[input, cached input, output, reasoning]`).
    fn report_tokens(&mut self, total: [i64; 4], last: [i64; 4]) {
        let tokens = |n: [i64; 4]| {
            json!({
                "totalTokens": n[0] + n[2], "inputTokens": n[0], "cachedInputTokens": n[1],
                "cacheWriteInputTokens": 0, "outputTokens": n[2], "reasoningOutputTokens": n[3]
            })
        };
        let line = fill(t::X_USAGE, &self.ids());
        if let Ok(mut value) = serde_json::from_str::<Value>(&line) {
            value["params"]["tokenUsage"]["total"] = tokens(total);
            value["params"]["tokenUsage"]["last"] = tokens(last);
            self.io.emit(&value.to_string());
        }
        self.totals = total;
        self.usage_sent = true;
    }

    /// The scenario's `usage` step: `{ total: {...}, last?: {...} }` with the app-server's own
    /// names (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningOutputTokens`).
    fn usage_step(&mut self, step: &Value) {
        let read = |value: Option<&Value>| -> Option<[i64; 4]> {
            let value = value?;
            let n = |key: &str| value.get(key).and_then(Value::as_i64).unwrap_or(0);
            Some([
                n("inputTokens"),
                n("cachedInputTokens"),
                n("outputTokens"),
                n("reasoningOutputTokens"),
            ])
        };
        let total = read(step.get("total")).unwrap_or(self.totals);
        let last = read(step.get("last")).unwrap_or(total);
        self.report_tokens(total, last);
    }

    fn complete(&mut self, status: &str) {
        if !self.usage_sent {
            // Codex reports the thread's running totals after each model call.
            let mut total = self.totals;
            for (sum, add) in total.iter_mut().zip(TURN_TOKENS) {
                *sum += add;
            }
            self.report_tokens(total, TURN_TOKENS);
        }
        let item = self.final_item.take();
        let view = if item.is_some() {
            "summary"
        } else {
            "notLoaded"
        };
        let items = raw(format!("[{}]", item.unwrap_or_default()));
        let duration = now_ms() - self.turn_started;
        self.emit(
            t::X_TURN_COMPLETED,
            &[
                ("items", items),
                ("view", json!(view)),
                ("status", json!(status)),
                ("duration", json!(duration)),
            ],
        );
        self.turn = None;
    }

    /// Ends the turn with `text` as the final answer.
    fn end(&mut self, text: Option<&str>) {
        if self.turn.is_none() {
            return;
        }
        let text = text.map_or_else(|| self.last_text.clone(), str::to_owned);
        if !text.is_empty() {
            self.message(&text, "final_answer");
        }
        self.hook(
            "Stop",
            json!({"stop_hook_active": false, "last_assistant_message": text}),
        );
        self.complete("completed");
    }

    fn message(&mut self, text: &str, phase: &str) {
        self.written(&[], 0, text, phase);
    }

    /// A message whose text comes in `pieces`, `ms` apart, before it is complete.
    fn written(&mut self, pieces: &[&str], ms: u64, text: &str, phase: &str) {
        let item = random_id("msg_", 50);
        for piece in pieces {
            self.emit(
                t::X_DELTA,
                &[("item", json!(item)), ("delta", json!(piece))],
            );
            std::thread::sleep(Duration::from_millis(ms));
        }
        let now = now_ms();
        self.emit(
            t::X_AGENT,
            &[
                ("item", json!(item)),
                ("text", json!(text)),
                ("phase", json!(phase)),
                ("tokens", json!(text.split_whitespace().count())),
            ],
        );
        self.last_text = text.to_owned();
        if phase == "final_answer" {
            self.final_item = Some(format!(
                r#"{{"type":"agentMessage","moderation":null,"id":{},"text":{},"phase":{},"memoryCitation":null,"delivery":null,"questions":null,"startedAtMs":{now},"completedAtMs":{now}}}"#,
                json!(item),
                json!(text),
                json!(phase)
            ));
        }
    }

    /// Asks the person `questions` and goes on with the turn (`request_user_input_async`).
    fn ask_aside(&self, questions: &Value) {
        let list = questions.as_array().cloned().unwrap_or_default();
        let asked: Vec<String> = list
            .iter()
            .map(|question| {
                let title = question["title"].as_str().unwrap_or_default();
                let options = question["options"].as_array().into_iter().flatten();
                let choices = options
                    .filter_map(Value::as_str)
                    .map(|o| format!("\n- {o}"));
                format!("{title}{}", choices.collect::<String>())
            })
            .collect();
        let questions: Vec<Value> = list
            .iter()
            .map(|question| json!({"title": question["title"], "options": question["options"]}))
            .collect();
        let values = [
            ("item", json!(random_id("call_", 20))),
            ("text", json!(asked.join("\n\n"))),
            ("questions", json!(questions)),
        ];
        self.emit(t::X_ASK_STARTED, &values);
        self.emit(t::X_ASK_COMPLETED, &values);
    }

    /// Waits for the next `turn/start`; `None` when stdin ended.
    fn next_start(&mut self) -> Option<Value> {
        loop {
            if !self.starts.is_empty() {
                return Some(self.starts.remove(0));
            }
            if let Watched::End =
                self.watch(Some(Instant::now() + Duration::from_millis(200)), None)
            {
                return None;
            }
        }
    }

    /// Sends a server request and waits for its answer. `Err` when the turn was interrupted or
    /// stdin ended meanwhile.
    fn ask(&mut self, template: &str, values: &[(&str, Value)]) -> Result<(i64, Value), Stop> {
        let id = self.next_request;
        self.next_request += 1;
        let mut all = vec![("id", json!(id))];
        all.extend(values.iter().cloned());
        self.emit(t::X_WAITING, &[]);
        self.emit(template, &all);
        match self.watch(None, Some(id)) {
            Watched::Answer(answer) => {
                self.emit(t::X_RESOLVED, &[("id", json!(id))]);
                self.emit(t::X_ACTIVE, &[]);
                Ok((id, answer))
            }
            Watched::Interrupt => Err(Stop::Interrupted),
            _ => Err(Stop::End),
        }
    }

    fn interrupted(&mut self) -> Stop {
        self.complete("interrupted");
        Stop::Interrupted
    }

    fn write_file(&mut self, path: &str, text: &str) -> Result<(), Stop> {
        let absolute = if Path::new(path).is_absolute() {
            PathBuf::from(path)
        } else {
            self.cwd.join(path)
        };
        let shown = absolute.to_string_lossy().into_owned();
        let existed = absolute.exists();
        let kind = if existed { "update" } else { "add" };
        let diff: String = text.lines().map(|l| format!("+{l}\n")).collect();
        let changes = raw(format!(
            r#"[{{"path":{},"kind":{{"type":{},"move_path":null}},"diff":{}}}]"#,
            json!(shown),
            json!(kind),
            json!(diff)
        ));
        let item = format!("exec-{}", uuid::Uuid::new_v4());
        let patch = format!(
            "*** Begin Patch\n*** {} File: {path}\n{diff}*** End Patch\n",
            if existed { "Update" } else { "Add" }
        );
        let fields = json!({"tool_name": "apply_patch", "tool_input": {"command": patch}, "tool_use_id": item});
        let pre = self.hook("PreToolUse", fields.clone());
        let values = [("item", json!(item)), ("changes", changes.clone())];
        self.emit(t::X_FILE_STARTED, &values);
        let mut allowed = !Self::denied_by_hook(&pre);
        if allowed && let Some(_approval) = self.approval.take() {
            match self.ask(t::X_FILE_APPROVAL, &[("item", json!(item))]) {
                Ok((_, answer)) => allowed = allows(&answer),
                Err(Stop::Interrupted) => {
                    self.emit(
                        t::X_FILE_COMPLETED,
                        &[
                            ("item", json!(item)),
                            ("changes", changes),
                            ("status", json!("declined")),
                        ],
                    );
                    return Err(self.interrupted());
                }
                Err(stop) => return Err(stop),
            }
        }
        if !allowed {
            self.emit(
                t::X_FILE_COMPLETED,
                &[
                    ("item", json!(item)),
                    ("changes", changes),
                    ("status", json!("declined")),
                ],
            );
            return Ok(());
        }
        if let Some(parent) = absolute.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&absolute, text);
        self.emit(
            t::X_FILE_COMPLETED,
            &[
                ("item", json!(item)),
                ("changes", changes),
                ("status", json!("completed")),
            ],
        );
        let mut post = fields;
        post["tool_response"] = json!("Success. Updated the following files:\n");
        self.hook("PostToolUse", post);
        Ok(())
    }

    fn run(&mut self, command: &str) -> Result<(), Stop> {
        let item = format!("exec-{}", uuid::Uuid::new_v4());
        let shell = format!("/bin/sh -lc {}", shell_quote(command));
        // Codex names what a command does; the recordings show `ls` as `listFiles`.
        let actions = if command.split_whitespace().next() == Some("ls") {
            raw(format!(
                r#"[{{"type":"listFiles","command":{},"path":null}}]"#,
                json!(command)
            ))
        } else {
            raw(format!(
                r#"[{{"type":"unknown","command":{}}}]"#,
                json!(command)
            ))
        };
        let values = vec![
            ("item", json!(item)),
            ("command", json!(shell)),
            ("actions", actions.clone()),
        ];
        let fields =
            json!({"tool_name": "Bash", "tool_input": {"command": command}, "tool_use_id": item});
        let pre = self.hook("PreToolUse", fields.clone());
        if Self::denied_by_hook(&pre) {
            self.emit(t::X_CMD_DECLINED, &values);
            return Ok(());
        }
        self.emit(t::X_CMD_STARTED, &values);
        if let Some(_approval) = self.approval.take() {
            let amendment = json!(["/bin/sh", "-lc", command]);
            let decisions = raw(format!(
                r#"["accept",{{"acceptWithExecpolicyAmendment":{{"execpolicy_amendment":{amendment}}}}},"cancel"]"#
            ));
            let mut asked = values.clone();
            asked.push(("amendment", amendment));
            asked.push(("decisions", decisions));
            match self.ask(t::X_CMD_APPROVAL, &asked) {
                Ok((_, answer)) if allows(&answer) => {}
                Ok(_) => {
                    self.emit(t::X_CMD_DECLINED, &values);
                    return Ok(());
                }
                Err(Stop::Interrupted) => {
                    self.emit(t::X_CMD_DECLINED, &values);
                    return Err(self.interrupted());
                }
                Err(stop) => return Err(stop),
            }
        }
        let cwd = self.cwd.clone();
        let ran = match self.io.start_command(command, &cwd) {
            Ok(()) => self.watch(None, None),
            Err(error) => Watched::Done(Some(Done {
                exit: 127,
                output: format!("sh: {error}"),
                ms: 0,
            })),
        };
        let done = match ran {
            Watched::Done(done) => done.unwrap_or(Done {
                exit: 1,
                output: String::new(),
                ms: 0,
            }),
            Watched::Interrupt => {
                let mut ended = values.clone();
                ended.extend([
                    ("pid", json!(std::process::id().to_string())),
                    ("status", json!("failed")),
                    ("output", Value::Null),
                    ("exit", Value::Null),
                    ("duration", Value::Null),
                ]);
                self.emit(t::X_CMD_COMPLETED, &ended);
                return Err(self.interrupted());
            }
            _ => return Err(Stop::End),
        };
        let mut ended = values;
        ended.extend([
            ("pid", json!(std::process::id().to_string())),
            (
                "status",
                json!(if done.exit == 0 {
                    "completed"
                } else {
                    "failed"
                }),
            ),
            ("output", json!(done.output)),
            ("exit", json!(done.exit)),
            ("duration", json!(done.ms)),
        ]);
        self.emit(t::X_CMD_COMPLETED, &ended);
        let mut post = fields;
        post["tool_response"] = json!(done.output);
        self.hook("PostToolUse", post);
        Ok(())
    }

    fn mcp(&mut self, step: &Value) -> Result<(), Stop> {
        let tool = step
            .get("tool")
            .and_then(Value::as_str)
            .unwrap_or("report_step")
            .to_owned();
        let server = step
            .get("server")
            .and_then(Value::as_str)
            .unwrap_or("lemonade")
            .to_owned();
        let arguments = step.get("arguments").cloned().unwrap_or(json!({}));
        let message = format!("Allow the {server} MCP server to run tool \"{tool}\"?");
        let asked = [
            ("server", json!(server)),
            ("tool", json!(tool)),
            ("arguments", arguments.clone()),
            ("message", json!(message)),
        ];
        let (_, answer) = match self.ask(ELICITATION, &asked) {
            Ok(answer) => answer,
            Err(Stop::Interrupted) => return Err(self.interrupted()),
            Err(stop) => return Err(stop),
        };
        self.io
            .log("note", &json!({"elicitation": answer.get("result")}));
        let item = format!("call_{}", random_id("", 24));
        let values = vec![
            ("item", json!(item)),
            ("server", json!(server)),
            ("tool", json!(tool)),
            ("arguments", arguments.clone()),
        ];
        self.emit(MCP_ITEM_STARTED, &values);
        let started = Instant::now();
        let mut ended = values;
        let result = if allows(&answer) {
            match self.call_mcp(&server, &tool, &arguments, step) {
                Ok(result) => result,
                Err(stop) => {
                    ended.extend([
                        ("status", json!("failed")),
                        ("result", Value::Null),
                        ("error", json!({"message": "MCP tool call interrupted"})),
                        ("duration", json!(started.elapsed().as_millis())),
                    ]);
                    self.emit(MCP_ITEM_COMPLETED, &ended);
                    return Err(match stop {
                        Stop::Interrupted => self.interrupted(),
                        Stop::End => Stop::End,
                    });
                }
            }
        } else {
            Err("user rejected MCP tool call".to_owned())
        };
        let (result, error) = match result {
            Ok(mut result) => {
                if result.get("structuredContent").is_none() {
                    result["structuredContent"] = Value::Null;
                }
                let error = if result["isError"] == true {
                    json!({"message": result["content"][0]["text"].as_str().unwrap_or("MCP tool error")})
                } else {
                    Value::Null
                };
                (result, error)
            }
            Err(message) => (Value::Null, json!({"message": message})),
        };
        ended.extend([
            (
                "status",
                json!(if error.is_null() {
                    "completed"
                } else {
                    "failed"
                }),
            ),
            ("result", result),
            ("error", error),
            ("duration", json!(started.elapsed().as_millis())),
        ]);
        self.emit(MCP_ITEM_COMPLETED, &ended);
        Ok(())
    }

    /// Forward to a configured server. Only a scenario naming an unconfigured server can
    /// use its canned result (the default for older scenarios is the original "ok").
    fn call_mcp(
        &mut self,
        name: &str,
        tool: &str,
        arguments: &Value,
        step: &Value,
    ) -> Result<Result<Value, String>, Stop> {
        let Some(mut server) = self.mcp_servers.remove(name) else {
            return Ok(Ok(step.get("result").cloned().unwrap_or_else(
                || json!({"content": [{"type": "text", "text": "ok"}], "structuredContent": null}),
            )));
        };
        let result = match &mut server {
            Ok(mcp) => match mcp.call(tool, arguments) {
                Ok(id) => self.wait_mcp(mcp, id),
                Err(error) => Ok(Err(error)),
            },
            Err(error) => Ok(Err(error.clone())),
        };
        self.mcp_servers.insert(name.to_owned(), server);
        result
    }

    fn wait_mcp(&mut self, mcp: &mut Mcp, id: i64) -> Result<Result<Value, String>, Stop> {
        let deadline = Instant::now() + mcp.tool_timeout;
        loop {
            if let Some(answer) = mcp.poll(id) {
                return Ok(answer);
            }
            if Instant::now() >= deadline {
                mcp.cancel(id);
                return Ok(Err("MCP tool call timed out.".to_owned()));
            }
            match self.watch(
                Some(deadline.min(Instant::now() + Duration::from_millis(20))),
                None,
            ) {
                Watched::Interrupt => {
                    mcp.cancel(id);
                    return Err(Stop::Interrupted);
                }
                Watched::End => {
                    mcp.cancel(id);
                    return Err(Stop::End);
                }
                _ => {}
            }
        }
    }

    fn exit(&mut self, code: i32) -> ! {
        self.mcp_servers.clear();
        self.io.exit(code)
    }

    fn step(&mut self, step: &Value) -> Result<(), Stop> {
        if let Some(expect) = step.get("expect").and_then(Value::as_str) {
            if expect == "steer" && self.turn.is_some() {
                while self.steers == 0 {
                    match self.watch(Some(Instant::now() + Duration::from_millis(200)), None) {
                        Watched::End => return Err(Stop::End),
                        Watched::Interrupt => return Err(self.interrupted()),
                        _ => {}
                    }
                }
                self.steers -= 1;
                return Ok(());
            }
            self.end(None);
            let start = self.next_start().ok_or(Stop::End)?;
            self.begin(&start);
            return Ok(());
        }
        let in_turn = self.turn.is_some();
        if let Some((pieces, ms)) = super::pieces(step) {
            if in_turn {
                self.written(&pieces, ms, &pieces.concat(), "commentary");
            }
        } else if let Some(text) = step.get("text").and_then(Value::as_str) {
            if in_turn {
                self.message(text, "commentary");
            }
        } else if let Some(questions) = step.get("ask") {
            if in_turn {
                self.ask_aside(questions);
            }
        } else if let Some(text) = step.get("result") {
            self.end(text.as_str());
        } else if let Some(write) = step.get("write") {
            if in_turn {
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
            }
        } else if let Some(command) = step.get("run").and_then(Value::as_str) {
            if in_turn {
                self.run(command)?;
            }
        } else if let Some(approve) = step.get("approve") {
            self.approval = Some(approve.clone());
        } else if let Some(account) = step.get("account").and_then(Value::as_str) {
            account.clone_into(&mut self.account);
        } else if let Some(usage) = step.get("usage") {
            if in_turn {
                self.usage_step(usage);
            }
        } else if let Some(mcp) = step.get("mcp") {
            if in_turn {
                self.mcp(mcp)?;
            }
        } else if let Some(ms) = step.get("sleep").and_then(Value::as_u64) {
            match self.watch(Some(Instant::now() + Duration::from_millis(ms)), None) {
                Watched::End => return Err(Stop::End),
                Watched::Interrupt => return Err(self.interrupted()),
                _ => {}
            }
        } else if let Some(code) = step.get("exit").and_then(Value::as_i64) {
            self.exit(i32::try_from(code).unwrap_or(1));
        } else if let Some(line) = step.get("emit") {
            let text = match line {
                Value::String(text) => text.clone(),
                other => other.to_string(),
            };
            let text = text
                .replace("{{thread}}", &self.thread.clone().unwrap_or_default())
                .replace("{{turn}}", &self.turn.clone().unwrap_or_default())
                .replace("{{cwd}}", &in_json(&self.cwd));
            self.io.emit(&text);
        }
        Ok(())
    }
}

/// Quotes a command for `sh -lc` as Codex shows it.
fn shell_quote(command: &str) -> String {
    format!("'{}'", command.replace('\'', r"'\''"))
}

pub fn run(io: Io, args: &[String], scenario: Scenario) -> i32 {
    if args.first().map(String::as_str) == Some("--version") {
        println!("codex-cli 0.180.0");
        return 0;
    }
    if args.first().map(String::as_str) == Some("login") {
        // `codex login status` (section 7.6).
        if scenario.login {
            println!("Logged in using ChatGPT");
            io.log("exit", &json!(0));
            return 0;
        }
        eprintln!("Not logged in");
        io.log("exit", &json!(1));
        return 1;
    }
    if args.first().map(String::as_str) != Some("app-server") {
        eprintln!("stand-in codex: only app-server and login status are played");
        return 2;
    }
    let mut agent = Agent {
        io,
        scenario,
        cwd: std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")),
        thread: None,
        turn: None,
        turn_started: 0,
        model: "gpt-6.3-astra".to_owned(),
        next_request: 0,
        steers: 0,
        starts: Vec::new(),
        approval: None,
        last_text: String::new(),
        final_item: None,
        started_hooks: false,
        account: "chatgpt".to_owned(),
        totals: [0; 4],
        usage_sent: false,
        late: Vec::new(),
        mcp_servers: BTreeMap::new(),
    };
    let steps = agent.scenario.steps.clone();
    let mut at = 0;
    while at < steps.len() {
        match agent.step(&steps[at]) {
            Ok(()) => at += 1,
            Err(Stop::End) => agent.exit(0),
            Err(Stop::Interrupted) => {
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
    // Out of steps: every further turn ends at once, until stdin ends.
    while let Some(start) = agent.next_start() {
        agent.begin(&start);
        agent.end(Some("Done."));
    }
    agent.exit(0)
}
