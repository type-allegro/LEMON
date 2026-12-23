//! Codex rollouts (docs/extension.md section 11.3): `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-
//! <thread id>.jsonl`. A line is `{ timestamp, ordinal, type, payload }`. The `item_completed`
//! events carry the app-server's items in PascalCase with snake_case fields; this reader turns
//! them into the camelCase items of the app-server and lets `session::codex::Parser` map them,
//! so a rollout and a driven stream give the same events.
use super::item::{Edit, EditKind, End, Item, line_time, no_file};
use crate::{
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
            if let Some(phase) = item.get("phase") {
                out.insert("phase".to_owned(), phase.clone());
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
    /// The turn that ended last, and how, until another one starts.
    over: Option<(String, End)>,
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown)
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
            // Replays of what the items say, and bookkeeping.
            "response_item" | "world_state" | "token_usage_record" | "compacted" => {}
            other => self.unknown.push(other.to_owned()),
        }
        items
    }

    fn event(&mut self, payload: &Value, at: i64, items: &mut Vec<Item>) {
        match text(payload, "type").unwrap_or("") {
            "item_started" | "item_completed" => {
                let completed = text(payload, "type") == Some("item_completed");
                let item = payload.get("item").unwrap_or(&Value::Null);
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
            "task_started" => self.over = None,
            "task_complete" | "turn_complete" => self.end_turn(payload, End::Done, at, items),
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

    fn end_turn(&mut self, payload: &Value, end: End, at: i64, items: &mut Vec<Item>) {
        self.over = text(payload, "turn_id").map(|turn| (turn.to_owned(), end));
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
        if kind == "Reasoning" || kind == "Plan" {
            return;
        }
        let converted = app_item(item);
        let converted_kind = text(&converted, "type").unwrap_or("").to_owned();
        let mut facts = Vec::new();
        let feed = |parser: &mut Parser, method: &str| {
            let message = json!({ "method": method, "params": {
                "item": converted,
                "startedAtMs": payload.get("started_at_ms"),
                "completedAtMs": payload.get("completed_at_ms"),
            } });
            parser
                .message(&message)
                .facts
                .into_iter()
                .filter(|f| !matches!(f, Fact::Usage { .. } | Fact::Started { .. }))
                .collect::<Vec<_>>()
        };
        if completed && runs(&converted_kind) {
            facts.extend(feed(&mut self.parser, "item/started"));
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
                .any(|f| matches!(f, Fact::Tool { name, .. } if name == "lemon/report_step"))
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
