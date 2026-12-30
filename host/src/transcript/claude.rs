//! Claude Code transcripts (docs/extension.md section 11.2): `~/.claude/projects/<slug>/<session
//! id>.jsonl`. Assistant and user lines carry the same `message` objects as the driven stream, so
//! the parser of `session::claude` maps them; this reader adds what only a transcript has: usage
//! per `message.id`, subagent activity (lines of the session's file, or a file of the sub-agent's
//! own), the generated title, modes, turn durations and the running cost.
use super::{
    item::{After, Asked, Edit, EditKind, End, Item, line_time, no_file},
    limit,
};
use crate::{
    approval::asks::Seen,
    hook::words,
    journal::{AGENT_TOOLS, Ran, SpoolFile},
    session::{
        Fact, background,
        claude::{Parser, Signal},
    },
    usage::claude::message_usage,
};
use serde_json::{Value, json};
use std::collections::HashMap;

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

const EDIT_TOOLS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];

/// The parts of a message this reader knows, the ones it stores nothing of included.
const CONTENT: &[&str] = &[
    "text",
    "thinking",
    "redacted_thinking",
    "tool_use",
    "tool_result",
    "image",
    "document",
    "server_tool_use",
    "web_search_tool_result",
    "fallback",
];

/// The reader of one Claude Code transcript.
#[derive(Debug, Default)]
pub struct Reader {
    parser: Parser,
    /// The claims, plans and thinking of the session's own lines (section 9.2).
    steps: Box<crate::steps::ClaudeReader>,
    /// Edit calls while they run: name and input.
    edits: HashMap<String, (String, Value)>,
    /// The sub-agent whose own file this is: every line of it is a sidechain line.
    agent: Option<String>,
    /// The calls that started a sub-agent and have no result yet: the newest is the one a
    /// sidechain line belongs to when the line does not name its agent.
    tasks: Vec<String>,
    /// A line since the last look at the folder of the sub-agents started one or named one.
    started: bool,
    mode: Option<String>,
    unknown: Vec<String>,
    /// The newest text of the session's own lines, until a later line says whether it was the
    /// turn's last (section 11.2).
    reply: Option<Held>,
    /// The time of the newest line of a message: what a turn that ended left without a result is
    /// not later than this.
    last: i64,
    /// The turn ended with this message of the agent (its ID) in this way, and no turn began since.
    ended: Option<(String, End)>,
    /// What the lines say of the calls, in a conversation that called LEMON.
    calls: Option<Box<Calls>>,
}

/// The calls of a conversation that called LEMON: when each ran, and what became of the request that
/// may wait for it (docs/desktop.md sections 6.3 and 7.8).
#[derive(Debug, Default)]
struct Calls {
    /// Those without a result.
    open: HashMap<String, Open>,
    /// Claude Code wrote a line when a call started: one without such a line waits for an answer.
    starts: bool,
    /// Calls the person refused in the terminal. The line after them says whether the turn stopped
    /// with it.
    refused: Vec<Asked>,
}

#[derive(Debug)]
struct Open {
    tool: String,
    input: Value,
    /// Its line `call-started` was there, which can stand before the call itself.
    started: bool,
}

impl Calls {
    /// The line `call-started`: whoever was asked let the call run.
    fn started(&mut self, line: &Value, child: Option<String>, at: i64, items: &mut Vec<Item>) {
        self.starts = true;
        let (Some(call), Some(tool)) = (text(line, "toolUseId"), text(line, "name")) else {
            return;
        };
        let asked = Asked {
            at,
            child,
            call: call.to_owned(),
            tool: tool.to_owned(),
            input: line.get("input").cloned().unwrap_or(Value::Null),
        };
        self.open.insert(
            call.to_owned(),
            Open {
                tool: asked.tool.clone(),
                input: asked.input.clone(),
                started: true,
            },
        );
        items.push(asked.seen(Seen::Started));
        items.push(Item::Ran {
            at,
            call: call.to_owned(),
            how: Ran::Began,
        });
    }

    fn asked(&mut self, call: &str, tool: &str, input: &Value, at: i64, items: &mut Vec<Item>) {
        if self.open.contains_key(call) {
            return;
        }
        let open = Open {
            tool: tool.to_owned(),
            input: input.clone(),
            started: false,
        };
        self.open.insert(call.to_owned(), open);
        if !self.starts {
            items.push(Item::Ran {
                at,
                call: call.to_owned(),
                how: Ran::Began,
            });
        }
    }

    /// The result of a call. A denial says who gave it: LEMON's own hook told its request already.
    fn result(
        &mut self,
        line: &Value,
        child: Option<String>,
        call: &str,
        at: i64,
        items: &mut Vec<Item>,
    ) {
        let Some(open) = self.open.remove(call) else {
            return;
        };
        let denied = rejects(line) && !open.started;
        items.push(Item::Ran {
            at,
            call: call.to_owned(),
            how: if denied {
                Ran::Never
            } else if background::goes_on(line.get("toolUseResult")) {
                Ran::Behind
            } else {
                Ran::Ended
            },
        });
        let answers = line.get("toolUseResult").and_then(|r| r.get("answers"));
        if let Some(answers) = answers.filter(|answers| answers.is_object()) {
            items.push(Item::Answered {
                at,
                call: call.to_owned(),
                answers: answers.clone(),
            });
        }
        if open.started {
            return;
        }
        let asked = Asked {
            at,
            child,
            call: call.to_owned(),
            tool: open.tool,
            input: open.input,
        };
        if !denied {
            items.push(asked.seen(Seen::Started));
        } else if text(line, "toolDenialKind") == Some(BY_PERSON) {
            self.refused.push(asked);
        } else if decision(line, "source") != Some("hook") {
            items.push(asked.seen(Seen::Refused));
        }
    }

    /// What a line of the conversation says of the calls refused before it.
    fn decide(&mut self, line: &Value, kind: &str) -> Vec<Item> {
        match kind {
            "user" if is_interrupt(line) => self.end(Seen::Stopped),
            "user" if text(line, "toolDenialKind") == Some(BY_PERSON) => Vec::new(),
            "user" | "assistant" | "system" => self.end(Seen::Refused),
            _ => Vec::new(),
        }
    }

    fn end(&mut self, how: Seen) -> Vec<Item> {
        let refused = std::mem::take(&mut self.refused);
        refused.into_iter().map(|asked| asked.seen(how)).collect()
    }
}

/// The `toolDenialKind` of a call the person refused in the terminal.
const BY_PERSON: &str = "user-rejected";

/// What the line of a result says about the decision whether the call may run.
fn decision<'a>(line: &'a Value, key: &str) -> Option<&'a str> {
    text(line.get("permissionDecision")?, key)
}

/// Whether the result in `line` is that of a call nobody let run.
fn rejects(line: &Value) -> bool {
    text(line, "toolDenialKind").is_some() || decision(line, "decision") == Some("reject")
}

/// Whether a line is Claude Code's own bookkeeping: it says nothing of the conversation.
fn is_bookkeeping(kind: &str) -> bool {
    matches!(
        kind,
        "atis-latch"
            | "call-started"
            | "data-flow-records"
            | "declined-call"
            | "file-history-delta"
            | "session-owner"
            | "tools-used"
    ) || kind.starts_with("api-request")
}

/// What the person typed, when the line is a command that starts a turn, such as
/// `/lemon app Fix the test`: no hook tells it in a conversation that called LEMON. Claude Code puts
/// the message of such a command first, and the name of one that it runs by itself (`/clear`). The
/// name also stands first when the person stops the turn before Claude Code has written the line, so
/// LEMON's own command is known by its name.
fn typed(line: &Value) -> Option<String> {
    let body = text(line.get("message")?, "content")?.trim();
    let of = |key: &str| {
        let (_, rest) = body.split_once(&format!("<{key}>"))?;
        rest.rsplit_once(&format!("</{key}>")).map(|(text, _)| text)
    };
    if !body.starts_with("<command-") {
        return None;
    }
    let (name, args) = (of("command-name")?, of("command-args").unwrap_or(""));
    let is_own = name.strip_prefix('/') == Some(words::NAME);
    (is_own || body.starts_with("<command-message>"))
        .then(|| format!("{name} {args}").trim().to_owned())
}

/// A text of the agent whose phase the lines read so far do not tell.
#[derive(Debug)]
struct Held {
    at: i64,
    id: String,
    text: String,
    /// Stored already with no phase, at the end of a pass.
    stored: bool,
    /// The turn is over after it, while a sub-agent works in the background.
    over: bool,
    /// Stored as such, at the end of a pass.
    told: bool,
}

impl Held {
    fn item(&self, phase: Option<&'static str>, background: bool) -> Item {
        Item::Reply {
            at: self.at,
            id: self.id.clone(),
            text: self.text.clone(),
            phase,
            background,
        }
    }
}

/// The blocks of an assistant line's message.
fn blocks(line: &Value) -> &[Value] {
    line.get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

/// What Claude Code writes in the person's place when the person stops a turn; ` for tool use]`
/// follows when a tool was asked for.
const INTERRUPTED: &str = "[Request interrupted by user";

/// Whether a line says that the person stopped the turn.
fn is_interrupt(line: &Value) -> bool {
    match line.get("message").and_then(|m| m.get("content")) {
        Some(Value::String(body)) => body.starts_with(INTERRUPTED),
        Some(Value::Array(blocks)) => blocks
            .iter()
            .filter(|b| text(b, "type") == Some("text"))
            .any(|b| text(b, "text").is_some_and(|t| t.starts_with(INTERRUPTED))),
        _ => false,
    }
}

/// Whether the message of an assistant line ended the turn: the model stopped by itself. After
/// `tool_use` and `pause_turn` it goes on, and after `max_tokens` Claude Code asks it to.
fn is_last(line: &Value) -> bool {
    matches!(
        line.get("message").and_then(|m| text(m, "stop_reason")),
        Some("end_turn" | "stop_sequence" | "refusal")
    ) && !calls_tool(line)
}

/// How a line of the session's own ends the turn it is of, if it does.
fn end_of(line: &Value, kind: &str) -> Option<End> {
    match kind {
        "assistant" if is_last(line) => Some(End::Done),
        "user" if is_interrupt(line) => Some(End::Interrupted),
        _ => None,
    }
}

fn calls_tool(line: &Value) -> bool {
    blocks(line)
        .iter()
        .any(|b| text(b, "type") == Some("tool_use"))
}

/// The text a user line holds as a prompt, or `None` for tool results, meta lines and command
/// output (section 11.2, Prompts).
pub fn prompt_of(line: &Value) -> Option<String> {
    if line.get("isMeta").and_then(Value::as_bool) == Some(true)
        || line.get("isCompactSummary").and_then(Value::as_bool) == Some(true)
        // Claude Code started this turn itself: background work ended.
        || background::starts_turn(line)
    {
        return None;
    }
    let content = line.get("message")?.get("content")?;
    let body = match content {
        Value::String(body) => body.clone(),
        Value::Array(blocks) => {
            if blocks
                .iter()
                .any(|b| text(b, "type") == Some("tool_result"))
            {
                return None;
            }
            let parts: Vec<&str> = blocks
                .iter()
                .filter(|b| text(b, "type") == Some("text"))
                .filter_map(|b| text(b, "text"))
                .collect();
            if parts.is_empty() {
                return None;
            }
            parts.join("\n")
        }
        _ => return None,
    };
    let trimmed = body.trim();
    let output = [
        "<command-name>",
        "<command-message>",
        "<local-command-stdout>",
        "<local-command-stderr>",
        "<local-command-caveat>",
        "<bash-input>",
        "<bash-stdout>",
        "<bash-stderr>",
        "Caveat: The messages below were generated by the user while running local commands",
        INTERRUPTED,
    ];
    if trimmed.is_empty() || output.iter().any(|p| trimmed.starts_with(p)) {
        return None;
    }
    Some(body)
}

/// Whether a user line holds a tool's result.
fn has_tool_result(line: &Value) -> bool {
    line.get("message")
        .and_then(|m| m.get("content"))
        .and_then(Value::as_array)
        .is_some_and(|blocks| {
            blocks
                .iter()
                .any(|b| text(b, "type") == Some("tool_result"))
        })
}

/// Whether a line of the session's own says that the turn before it is over: the next prompt, the
/// summary of the `Stop` hooks or the turn's duration.
fn ends_turn(line: &Value, kind: &str) -> bool {
    match kind {
        "user" => prompt_of(line).is_some() || background::starts_turn(line),
        "system" => matches!(
            text(line, "subtype"),
            Some("stop_hook_summary" | "turn_duration")
        ),
        _ => false,
    }
}

/// The item of what the steps reader found, if anything.
fn steps_item(parsed: crate::steps::Parsed) -> Option<Item> {
    (!parsed.steps.is_empty() || !parsed.thinking.is_empty()).then_some(Item::Steps { parsed })
}

fn edit_of(call: &str, name: &str, input: &Value, path: &str, at: i64) -> Edit {
    let kind = match name {
        "Write" => EditKind::Full(text(input, "content").unwrap_or("").to_owned()),
        "Edit" => EditKind::Patch {
            old: text(input, "old_string").map(str::to_owned),
            new: text(input, "new_string").map(str::to_owned),
            diff: None,
        },
        "MultiEdit" => {
            let edits = input
                .get("edits")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let join = |key: &str| {
                edits
                    .iter()
                    .filter_map(|e| text(e, key))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            EditKind::Patch {
                old: Some(join("old_string")),
                new: Some(join("new_string")),
                diff: None,
            }
        }
        _ => EditKind::Patch {
            old: None,
            new: text(input, "new_source").map(str::to_owned),
            diff: None,
        },
    };
    Edit {
        at,
        call: call.to_owned(),
        name: name.to_owned(),
        path: path.to_owned(),
        kind,
        before: None,
        after: After::default(),
        subagent: None,
    }
}

/// What the result in `line` says of the file after the edit tool `name` ran with `input`: the text
/// from before it with the replacements made, and the patch with its places. The lines of that patch
/// can have other white space than the file.
fn after_of(line: &Value, name: &str, input: &Value) -> After {
    let Some(result) = line.get("toolUseResult") else {
        return After::default();
    };
    let whole = || {
        let mut body = text(result, "originalFile")?.to_owned();
        let edits = match name {
            // The person can have changed what the tool was asked for before letting it run.
            "Edit" => vec![json!({
                "old_string": text(result, "oldString").or(text(input, "old_string"))?,
                "new_string": text(result, "newString").or(text(input, "new_string"))?,
                "replace_all": result.get("replaceAll").or(input.get("replace_all")),
            })],
            "MultiEdit" => input.get("edits")?.as_array()?.clone(),
            _ => return None,
        };
        for edit in &edits {
            let (old, new) = (text(edit, "old_string")?, text(edit, "new_string")?);
            body = match edit.get("replace_all").and_then(Value::as_bool) {
                _ if old.is_empty() && body.is_empty() => new.to_owned(),
                _ if old.is_empty() || !body.contains(old) => return None,
                Some(true) => body.replace(old, new),
                _ => body.replacen(old, new, 1),
            };
        }
        Some(body)
    };
    After {
        whole: whole(),
        diff: result.get("structuredPatch").and_then(diff_of),
    }
}

/// A `structuredPatch` as a unified diff. A hunk without old or without new lines counts from the
/// line it stands at, and a diff names the line before it.
fn diff_of(hunks: &Value) -> Option<String> {
    let mut diff = String::new();
    for hunk in hunks.as_array()? {
        let number = |key: &str| hunk.get(key).and_then(Value::as_i64);
        let range = |start: &str, count: &str| {
            let (start, count) = (number(start)?, number(count)?);
            Some(format!("{},{count}", start - i64::from(count == 0)))
        };
        let (old, new) = (
            range("oldStart", "oldLines")?,
            range("newStart", "newLines")?,
        );
        diff.push_str(&format!("@@ -{old} +{new} @@\n"));
        for line in hunk.get("lines")?.as_array()? {
            diff.push_str(line.as_str()?);
            diff.push('\n');
        }
    }
    (!diff.is_empty()).then_some(diff)
}

/// The ID of the message a line holds, empty when it has none.
fn message_id(line: &Value) -> &str {
    line.get("message")
        .and_then(|m| text(m, "id"))
        .unwrap_or("")
}

/// Whether Claude Code wrote this assistant line itself, in place of the model's: a note such as
/// `No response requested.` after an interrupted turn, or an error of the API.
fn is_own(line: &Value) -> bool {
    line.get("message").and_then(|m| text(m, "model")) == Some("<synthetic>")
        || line.get("isApiErrorMessage").and_then(Value::as_bool) == Some(true)
}

/// The error a line of its own reports: the line's text, else what its `error` field says.
fn error_of(line: &Value) -> Option<String> {
    let error = line.get("error").filter(|e| !e.is_null());
    if error.is_none() && line.get("isApiErrorMessage").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let said: Vec<&str> = blocks(line)
        .iter()
        .filter_map(|b| text(b, "text"))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect();
    if !said.is_empty() {
        return Some(said.join("\n"));
    }
    error.map(|e| match e {
        Value::String(name) => name.clone(),
        other => text(other, "message").map_or_else(|| other.to_string(), str::to_owned),
    })
}

/// Whether the result in `line` says that the call made the file `path`: `create`, with no text
/// from before.
fn created(line: &Value, path: &str) -> bool {
    line.get("toolUseResult")
        .or_else(|| line.get("tool_use_result"))
        .is_some_and(|result| {
            text(result, "type") == Some("create")
                && text(result, "filePath") == Some(path)
                && text(result, "originalFile").is_none()
        })
}

impl Reader {
    pub fn new() -> Self {
        Self::default()
    }

    /// The reader of the file the sub-agent `agent` has of its own.
    pub fn of_subagent(agent: &str) -> Self {
        Self {
            agent: Some(agent.to_owned()),
            ..Self::default()
        }
    }

    /// Reads the conversation as one that called LEMON.
    pub fn follow(mut self) -> Self {
        self.calls = Some(Box::default());
        self
    }

    /// A reader of the same file from its first line.
    pub fn again(&self) -> Self {
        Self {
            agent: self.agent.clone(),
            calls: self.calls.as_ref().map(|_| Box::default()),
            ..Self::default()
        }
    }

    /// Whether the file of a new sub-agent can come now: a call that starts one has no result yet,
    /// or one of the lines since the last question had such a call or such a result.
    pub fn starts_subagent(&mut self) -> bool {
        std::mem::take(&mut self.started) || !self.tasks.is_empty()
    }

    /// The names of the line types this reader did not know since the last call.
    pub fn take_unknown(&mut self) -> Vec<String> {
        std::mem::take(&mut self.unknown)
    }

    /// Whether an edit has no result yet. The lines from its call on are read again by a host that
    /// restarts now: a reader that begins after them would not know the edit, nor the commands of
    /// its message that wait for it (section 3.3). The same holds for a sub-agent that works in
    /// the background: nothing after its start says so again.
    pub fn waits(&self) -> bool {
        self.parser.editing() || self.steps.background.works()
    }

    /// Whether the newest text of the agent waits for the line that says its phase.
    pub fn unsaid(&self) -> bool {
        self.reply.as_ref().is_some_and(|held| !held.stored)
    }

    /// Whether the person refused a call and no line after it says yet if the turn stopped with it.
    pub fn holds(&self) -> bool {
        (self.calls.as_ref()).is_some_and(|calls| !calls.refused.is_empty())
    }

    /// The calls it held for a next line that did not come: the turn did not stop.
    pub fn let_go(&mut self) -> Vec<Item> {
        let calls = self.calls.as_mut();
        calls.map_or_else(Vec::new, |calls| calls.end(Seen::Refused))
    }

    /// The commands that waited for an edit when the session ended, so that none is lost. They
    /// never ran, as far as the transcript says; their time is that of the last line.
    pub fn over(&mut self) -> Vec<Item> {
        let facts = self.parser.over();
        self.steps.background.clear();
        let mut items = self.held_items(facts);
        items.extend(self.let_go());
        items
    }

    fn held_items(&self, facts: Vec<Fact>) -> Vec<Item> {
        if facts.is_empty() {
            return Vec::new();
        }
        vec![Item::Facts {
            at: self.last,
            facts,
        }]
    }

    /// What the transcript holds once it has no more lines: the text the agent wrote last is its
    /// final message, and its `done` step (an import reads a transcript to its end).
    pub fn end(&mut self) -> Vec<Item> {
        let interim = self.steps.background.works();
        let mut items = self.over();
        items.extend(self.turn_ended(interim));
        items
    }

    /// What a pass that read every complete line leaves: the newest text, stored with no phase
    /// until a later line or the `Stop` hook tells whether it was the turn's last (sections 3.3 and
    /// 11.2). It stays held, so that the next line still decides its phase.
    pub fn pause(&mut self) -> Vec<Item> {
        let Some(held) = &mut self.reply else {
            return Vec::new();
        };
        if !held.over {
            if std::mem::replace(&mut held.stored, true) {
                return Vec::new();
            }
            return vec![held.item(None, false)];
        }
        // The turn is over and no line after it told more: a sub-agent works on. The turn's
        // duration may still say that none does.
        if std::mem::replace(&mut held.told, true) {
            return Vec::new();
        }
        let mut items = vec![held.item(Some("commentary"), true)];
        items.extend(steps_item(self.steps.end_turn(true)));
        items
    }

    /// The held text with the phase a line gave it.
    fn settle(&mut self, phase: &'static str, background: bool) -> Option<Item> {
        let held = self.reply.take()?;
        Some(held.item(Some(phase), background))
    }

    /// The text the turn ended with and its step: the final message, or commentary when a
    /// sub-agent works on in the background (`interim`, section 9.2).
    fn turn_ended(&mut self, interim: bool) -> Vec<Item> {
        let phase = if interim { "commentary" } else { "final" };
        let mut items = Vec::new();
        items.extend(self.settle(phase, interim));
        items.extend(steps_item(self.steps.end_turn(interim)));
        items
    }

    /// What a line of the session's own says about the held text, before the line's own items:
    /// a tool call or more text after it makes it commentary; a prompt, the summary of the `Stop`
    /// hooks or the turn's duration ends the turn and makes it the final message. A turn that
    /// ended while a sub-agent works in the background has no final message: the line after the
    /// summary tells (the duration with its count, or the turn Claude Code starts itself).
    fn decide(&mut self, line: &Value, kind: &str) -> Vec<Item> {
        let background = &mut self.steps.background;
        let interim = match kind {
            "assistant" => {
                let said = blocks(line).iter().any(|b| match text(b, "type") {
                    Some("tool_use") => true,
                    Some("text") => text(b, "text").is_some_and(|t| !t.trim().is_empty()),
                    _ => false,
                });
                let held = said.then(|| self.settle("commentary", false)).flatten();
                return held.into_iter().collect();
            }
            "user" if background::starts_turn(line) => return self.turn_ended(true),
            "user" if prompt_of(line).is_some() => background.works(),
            "system" => match text(line, "subtype") {
                Some("turn_duration") => background.at_duration(line),
                Some("stop_hook_summary") if background.works() => {
                    if let Some(held) = &mut self.reply {
                        held.over = true;
                    }
                    return Vec::new();
                }
                Some("stop_hook_summary") => false,
                _ => return Vec::new(),
            },
            _ => return Vec::new(),
        };
        let phase = if interim { "commentary" } else { "final" };
        self.settle(phase, interim).into_iter().collect()
    }

    /// What one line says. `fallback` is the time to use for a line without a timestamp.
    pub fn line(&mut self, line: &Value, fallback: i64) -> Vec<Item> {
        let at = line_time(line).unwrap_or(fallback);
        let kind = text(line, "type").unwrap_or("");
        let mut items = Vec::new();
        if is_bookkeeping(kind) {
            let child = self.child(line);
            if let Some(calls) = self.calls.as_mut().filter(|_| kind == "call-started") {
                calls.started(line, child, at, &mut items);
            }
            return items;
        }
        let command;
        let line = match typed(line).filter(|_| kind == "user" && self.calls.is_some()) {
            Some(typed) => {
                let mut of = line.clone();
                of["message"]["content"] = json!(typed);
                command = of;
                &command
            }
            None => line,
        };
        if let Some(calls) = self
            .calls
            .as_mut()
            .filter(|calls| !calls.refused.is_empty())
        {
            items.extend(calls.decide(line, kind));
        }
        // A subagent's lines are its own; a user line is read as a prompt or as tool results,
        // never as command output or a meta line.
        let sidechain = self.agent.is_some()
            || line.get("isSidechain").and_then(Value::as_bool) == Some(true)
            || line.get("agentId").is_some_and(|a| !a.is_null());
        // A line Claude Code wrote itself is no reply and names no model of the session (section
        // 11.2). Only an error of the API says something: why the turn ended.
        if kind == "assistant" && is_own(line) {
            if !sidechain && let Some(error) = error_of(line) {
                items.extend(self.turn_over());
                items.extend(self.settle("commentary", false));
                let key = text(line, "uuid").map_or_else(|| at.to_string(), str::to_owned);
                let limit = limit::of_claude(line, &error, at, &key);
                items.push(limit.unwrap_or(Item::Error {
                    at,
                    key,
                    text: error,
                }));
                self.end_turn(line, End::Failed, at, &mut items);
            }
            return items;
        }
        let end = end_of(line, kind).filter(|_| !sidechain);
        // The phase of the text held before this line comes first: its message is stored before
        // the steps and events of the line that decided it, as it was written before them.
        if !sidechain {
            if end.is_some() || ends_turn(line, kind) {
                items.extend(self.turn_over());
            }
            self.steps.background.line(line);
            items.extend(self.decide(line, kind));
            let queued = background::queued(line);
            if let Some(body) = background::told(line).or(queued) {
                let mut facts = background::reports(body);
                // A sub-agent is told when the agent hears of it.
                facts.retain(|f| queued.is_none() || matches!(f, Fact::CommandEnd { .. }));
                for fact in facts.iter().filter(|_| self.calls.is_some()) {
                    if let Fact::CommandEnd { call, .. } = fact {
                        items.push(Item::Ran {
                            at,
                            call: call.clone(),
                            how: Ran::Ended,
                        });
                    }
                }
                if background::starts_turn(line) {
                    facts.insert(0, Fact::Continued);
                }
                if !facts.is_empty() {
                    items.push(Item::Facts { at, facts });
                }
            }
            self.go_on(line, kind, at, &mut items);
        }
        if matches!(kind, "assistant" | "user") {
            self.last = at;
        }
        let marked;
        let line = if sidechain && matches!(kind, "assistant" | "user") {
            marked = self.marked(line);
            &marked
        } else {
            line
        };
        let steps = match kind {
            "assistant" => true,
            "system" => !sidechain,
            "user" => has_tool_result(line) || !sidechain && prompt_of(line).is_some(),
            _ => false,
        };
        if steps {
            items.extend(steps_item(self.steps.line(line, at)));
        }
        match kind {
            "assistant" | "user" => self.message(line, kind, at, sidechain, &mut items),
            // What else the file of a sub-agent holds is of its own work: the session has its
            // title, its mode and its turns from its own file.
            "summary" | "ai-title" | "cost-state" | "permission-mode" | "mode" | "system"
                if self.agent.is_some() => {}
            "summary" => {
                if let Some(body) = text(line, "summary").filter(|s| !s.trim().is_empty()) {
                    items.push(Item::Title {
                        at,
                        text: body.trim().to_owned(),
                    });
                }
            }
            "ai-title" => {
                if let Some(body) = ["aiTitle", "title", "summary"]
                    .iter()
                    .find_map(|k| text(line, k))
                    .filter(|s| !s.trim().is_empty())
                {
                    items.push(Item::Title {
                        at,
                        text: body.trim().to_owned(),
                    });
                }
            }
            "cost-state" => {
                if let Some(usd) = crate::usage::claude::cost_state(line) {
                    items.push(Item::Cost { at, usd });
                }
            }
            "permission-mode" | "mode" => {
                if let Some(mode) = ["permissionMode", "mode"]
                    .iter()
                    .find_map(|k| text(line, k))
                    && self.mode.as_deref() != Some(mode)
                {
                    self.mode = Some(mode.to_owned());
                    items.push(Item::Mode {
                        at,
                        mode: mode.to_owned(),
                    });
                }
            }
            "system" => match text(line, "subtype").unwrap_or("") {
                "turn_duration" => {
                    if let Some(ms) = ["durationMs", "duration_ms"]
                        .iter()
                        .find_map(|k| line.get(*k).and_then(Value::as_i64))
                    {
                        items.push(Item::TurnDuration { at, ms });
                    }
                }
                "init" | "local_command" | "compact_boundary" | "stop_hook_summary"
                | "informational" => {}
                other => self.unknown.push(format!("system/{other}")),
            },
            // Claude Code's own file backups: LEMON keeps its own versions (section 11.2).
            "file-history-snapshot" | "queue-operation" | "last-prompt" | "attachment" => {}
            other => self.unknown.push(other.to_owned()),
        }
        if let Some(end) = end {
            match end {
                End::Interrupted => items.extend(self.settle("commentary", false)),
                // No final message (section 9.2): a line after it, or the end of the pass, says so.
                End::Done if self.steps.background.works() => {
                    if let Some(held) = &mut self.reply {
                        held.over = true;
                    }
                    self.end_turn(line, End::Interim, at, &mut items);
                    return items;
                }
                // The text may still be followed by another one of the same message.
                _ => items.extend(self.pause()),
            }
            self.end_turn(line, end, at, &mut items);
        }
        items
    }

    /// The commands that still waited for an edit of a turn that ended: it leaves none behind.
    fn turn_over(&mut self) -> Vec<Item> {
        let held = self.parser.turn_over();
        self.held_items(held)
    }

    /// The turn ended with this line. The last item of the line: what it held comes before.
    fn end_turn(&mut self, line: &Value, end: End, at: i64, items: &mut Vec<Item>) {
        self.ended = Some((message_id(line).to_owned(), end));
        items.push(Item::Idle { at, end });
    }

    /// The duration line of a turn that ended counts the sub-agents that work on, and has the last
    /// word: it knows of one nobody saw start, and of one that was stopped (section 9.2).
    fn recount(&mut self, line: &Value, at: i64, items: &mut Vec<Item>) {
        let waits = self.steps.background.at_duration(line);
        if let Some((_, end @ (End::Done | End::Interim))) = &mut self.ended
            && (*end == End::Interim) != waits
        {
            *end = if waits { End::Interim } else { End::Done };
            items.push(Item::Recount { at, waits });
        }
    }

    /// Whether the turn that had ended goes on with this line: another message of the agent with no
    /// prompt between, or a tool call.
    fn go_on(&mut self, line: &Value, kind: &str, at: i64, items: &mut Vec<Item>) {
        match (kind, &self.ended) {
            ("user", Some(_)) if ends_turn(line, kind) => self.ended = None,
            ("system", Some(_)) if text(line, "subtype") == Some("turn_duration") => {
                self.recount(line, at, items);
            }
            ("assistant", Some((ended, _))) if message_id(line) != ended || calls_tool(line) => {
                self.ended = None;
                items.push(Item::WentOn { at });
            }
            _ => {}
        }
    }

    /// The sub-agent whose line this is, by the name its hooks have for it too.
    fn child(&self, line: &Value) -> Option<String> {
        text(line, "agentId")
            .or(self.agent.as_deref())
            .map(str::to_owned)
    }

    /// A line of a sub-agent as one of the driven stream, which names whose it is.
    fn marked(&self, line: &Value) -> Value {
        let owner = text(line, "agentId")
            .or(self.agent.as_deref())
            .or_else(|| text(line, "parent_tool_use_id"))
            .or_else(|| self.tasks.last().map(String::as_str))
            // Nobody names the sub-agent: its words are not the session's all the same.
            .unwrap_or("sidechain");
        let mut marked = line.clone();
        marked["parent_tool_use_id"] = json!(owner);
        marked
    }

    fn message(
        &mut self,
        line: &Value,
        kind: &str,
        at: i64,
        sidechain: bool,
        items: &mut Vec<Item>,
    ) {
        let subagent = text(line, "parent_tool_use_id").filter(|_| sidechain);
        let mut facts = Vec::new();
        // What a result says of its request comes after the event it completes.
        let mut after = Vec::new();
        if kind == "user"
            && let Some(prompt) = prompt_of(line)
            && !sidechain
        {
            facts.push(Fact::Prompt {
                id: None,
                text: prompt,
            });
        }
        if kind == "assistant" {
            // Remember what an edit tool is asked to write before its result arrives.
            for block in line
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if text(block, "type") == Some("tool_use")
                    && let (Some(id), Some(name)) = (text(block, "id"), text(block, "name"))
                {
                    if EDIT_TOOLS.contains(&name) {
                        self.edits.insert(
                            id.to_owned(),
                            (
                                name.to_owned(),
                                block.get("input").cloned().unwrap_or(Value::Null),
                            ),
                        );
                    }
                    if AGENT_TOOLS.contains(&name) {
                        self.tasks.push(id.to_owned());
                        self.started = true;
                    }
                }
            }
        }
        for block in blocks(line) {
            if let Some(kind) = text(block, "type")
                && !CONTENT.contains(&kind)
            {
                self.unknown.push(format!("content/{kind}"));
            }
        }
        let child = self.child(line);
        if let Some(calls) = &mut self.calls {
            for block in blocks(line) {
                match (text(block, "type"), text(block, "id"), text(block, "name")) {
                    (Some("tool_use"), Some(id), Some(name)) => {
                        let input = block.get("input").unwrap_or(&Value::Null);
                        calls.asked(id, name, input, at, items);
                    }
                    (Some("tool_result"), ..) => {
                        if let Some(id) = text(block, "tool_use_id") {
                            calls.result(line, child.clone(), id, at, &mut after);
                        }
                    }
                    _ => {}
                }
            }
        }
        self.started |= line
            .get("toolUseResult")
            .is_some_and(|result| text(result, "agentId").is_some());
        let parsed = self.parser.line(line);
        let tool_use = parsed
            .signals
            .iter()
            .any(|s| matches!(s, Signal::ToolUse { .. }));
        for signal in &parsed.signals {
            match signal {
                Signal::Unknown(name) => self.unknown.push(name.clone()),
                Signal::ToolResult { id } => self.tasks.retain(|t| t != id),
                _ => {}
            }
        }
        let mut before: Option<(String, SpoolFile)> = None;
        let mut nested = Vec::new();
        for fact in parsed.facts {
            // The extension's MCP server: its calls are reports, not work, as those of the app's.
            if matches!(&fact, Fact::Tool { name, .. } if name.starts_with("mcp__lemon__")) {
                continue;
            }
            if let (Fact::Subagent { call, .. }, Some(agent)) = (&fact, subagent) {
                nested.push(Item::Nested {
                    call: call.clone(),
                    subagent: agent.to_owned(),
                });
            }
            match fact {
                Fact::Usage { .. } | Fact::Started { .. } => {}
                Fact::EditBaseline { call, file } => before = Some((call, file)),
                Fact::Edit { call, path, .. } => {
                    if !facts.is_empty() {
                        items.push(Item::Facts {
                            at,
                            facts: std::mem::take(&mut facts),
                        });
                    }
                    match self.edits.remove(&call) {
                        Some((name, input)) => {
                            let mut edit = edit_of(&call, &name, &input, &path, at);
                            edit.before = before
                                .take()
                                .filter(|(of, _)| *of == call)
                                .map(|(_, file)| file)
                                .or_else(|| created(line, &path).then(|| no_file(&path)));
                            if self.calls.is_some() {
                                edit.after = after_of(line, &name, &input);
                            }
                            edit.subagent = subagent.map(str::to_owned);
                            items.push(Item::Edit(edit));
                        }
                        None => facts.push(Fact::Edit {
                            call,
                            name: "Edit".to_owned(),
                            path,
                            file: None,
                            subagent: subagent.map(str::to_owned),
                        }),
                    }
                }
                other => facts.push(other),
            }
        }
        // The last text of a line with no tool call may be the turn's final message: the next
        // line tells (section 11.2). A text without a message ID cannot be found again, so it is
        // stored as it comes.
        if kind == "assistant"
            && !sidechain
            && !tool_use
            && let Some(index) = facts
                .iter()
                .rposition(|f| matches!(f, Fact::Message { id: Some(_), .. }))
            && let Fact::Message {
                id: Some(id), text, ..
            } = facts.remove(index)
        {
            self.reply = Some(Held {
                at,
                id,
                text,
                stored: false,
                over: false,
                told: false,
            });
        }
        if !facts.is_empty() {
            items.push(Item::Facts { at, facts });
        }
        items.extend(nested);
        items.extend(after);
        if kind == "assistant"
            && let Some(found) = message_usage(line)
        {
            let window = found
                .inc
                .model
                .as_deref()
                .filter(|_| !sidechain)
                .map(crate::usage::claude::context_window);
            items.push(Item::Usage {
                at,
                key: found.id,
                context_used: (!sidechain).then_some(found.context_used),
                inc: found.inc,
                window,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coderun::Interpreter;

    /// A synthetic transcript: text, thinking, tool calls, usage, a model change, a sidechain
    /// subagent and a summary (C1).
    pub const SYNTHETIC: &str = r#"{"type":"summary","summary":"Fix the units test","leafUuid":"x"}
{"type":"user","uuid":"u1","sessionId":"s1","timestamp":"2026-12-17T10:00:00.000Z","cwd":"/work/units","message":{"role":"user","content":"Fix the failing test in src/units.js"}}
{"type":"assistant","uuid":"a1","timestamp":"2026-12-17T10:00:02.000Z","message":{"id":"msg_1","model":"claude-opus-5-6","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"s"},{"type":"text","text":"I'll run the tests first to see the failure."},{"type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"npm test"}}],"usage":{"input_tokens":3,"output_tokens":40,"cache_read_input_tokens":1000,"cache_creation_input_tokens":200}}}
{"type":"user","uuid":"u2","timestamp":"2026-12-17T10:00:04.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","is_error":true,"content":"Exit code 1\nfail: expected 32"}]}}
{"type":"assistant","uuid":"a2","timestamp":"2026-12-17T10:00:06.000Z","message":{"id":"msg_2","model":"claude-sonnet-5-6","role":"assistant","content":[{"type":"tool_use","id":"toolu_2","name":"Task","input":{"description":"Look for the conversion","subagent_type":"Explore","prompt":"find toCelsius"}}],"usage":{"input_tokens":4,"output_tokens":10,"cache_read_input_tokens":1200,"cache_creation_input_tokens":0}}}
{"type":"assistant","uuid":"s1","isSidechain":true,"agentId":"agent-7","timestamp":"2026-12-17T10:00:08.000Z","message":{"id":"msg_s1","model":"claude-haiku-5-5","role":"assistant","content":[{"type":"tool_use","id":"toolu_s1","name":"Grep","input":{"pattern":"toCelsius","path":"/work/units"}}],"usage":{"input_tokens":1,"output_tokens":5,"cache_read_input_tokens":300,"cache_creation_input_tokens":0}}}
{"type":"user","uuid":"su1","isSidechain":true,"agentId":"agent-7","timestamp":"2026-12-17T10:00:09.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_s1","content":"src/units.js:3"}]}}
{"type":"user","uuid":"u3","timestamp":"2026-12-17T10:00:12.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_2","content":"It is in src/units.js"}]}}
{"type":"assistant","uuid":"a3","timestamp":"2026-12-17T10:00:14.000Z","message":{"id":"msg_3","model":"claude-sonnet-5-6","role":"assistant","content":[{"type":"tool_use","id":"toolu_3","name":"Write","input":{"file_path":"/work/units/src/kelvin.js","content":"export const toKelvin = (c) => c + 273.15;\n"}}],"usage":{"input_tokens":2,"output_tokens":30,"cache_read_input_tokens":1300,"cache_creation_input_tokens":10}}}
{"type":"user","uuid":"u4","timestamp":"2026-12-17T10:00:15.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_3","content":"ok"}]}}
{"type":"assistant","uuid":"a3b","timestamp":"2026-12-17T10:00:15.500Z","message":{"id":"msg_3","model":"claude-sonnet-5-6","role":"assistant","content":[{"type":"text","text":"Done: kelvin.js exists."}],"usage":{"input_tokens":2,"output_tokens":30,"cache_read_input_tokens":1300,"cache_creation_input_tokens":10}}}
{"type":"ai-title","aiTitle":"Add kelvin conversion","sessionId":"s1"}
{"type":"permission-mode","permissionMode":"plan","sessionId":"s1"}
{"type":"cost-state","costUSD":0.42}
{"type":"system","subtype":"turn_duration","durationMs":15500,"timestamp":"2026-12-17T10:00:16.000Z"}
{"type":"file-history-snapshot","messageId":"m","snapshot":{}}
{"type":"queue-wombat","x":1}
"#;

    fn read(text: &str) -> (Vec<Item>, Vec<String>) {
        let mut reader = Reader::new();
        let mut items = Vec::new();
        for line in text.lines() {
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
    fn c1_a_transcript_becomes_narration_calls_usage_models_and_subagents() {
        let (items, unknown) = read(SYNTHETIC);
        let facts = facts(&items);
        // The prompt, the narration (commentary) and the command with its failure.
        assert!(
            matches!(facts[0], Fact::Prompt { text, .. } if text.starts_with("Fix the failing"))
        );
        assert!(facts.iter().any(|f| matches!(f,
            Fact::Message { id: Some(id), text, phase: Some("commentary"), subagent: None }
            if id == "msg_1#1" && text.starts_with("I'll run the tests"))));
        assert!(facts.iter().any(|f| matches!(f,
            Fact::Command { call, command, shell: Some(Interpreter::Bash), subagent: None } if call == "toolu_1" && command == "npm test")));
        assert!(facts.iter().any(|f| matches!(f,
            Fact::CommandEnd { call, exit: Some(1), failed: true, .. } if call == "toolu_1")));
        // Model changes: opus to sonnet (the sidechain's haiku is not the session's model).
        let models: Vec<_> = facts
            .iter()
            .filter_map(|f| match f {
                Fact::Model { from, to, .. } => Some((from.clone(), to.clone())),
                _ => None,
            })
            .collect();
        assert_eq!(
            models,
            [(
                Some("claude-opus-5-6".to_owned()),
                "claude-sonnet-5-6".to_owned()
            )]
        );
        // The subagent: start with the Task's description and type, its sidechain call carries
        // the ID its lines name, and it ends with the Task's result.
        assert!(
            facts.iter().any(|f| matches!(f,
            Fact::Subagent { call, phase: "start", description, kind: Some(kind), .. }
            if call == "toolu_2" && description == "Look for the conversion" && kind == "Explore"))
        );
        assert!(facts.iter().any(|f| matches!(f,
            Fact::Read { call, subagent: Some(agent), .. } if call == "toolu_s1" && agent == "agent-7")));
        assert!(
            facts.iter().any(
                |f| matches!(f, Fact::Subagent { call, phase: "end", .. } if call == "toolu_2")
            )
        );
        // Usage once per message: the second line of msg_3 repeats the key.
        let keys: Vec<&str> = items
            .iter()
            .filter_map(|i| match i {
                Item::Usage { key, .. } => Some(key.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(keys, ["msg_1", "msg_2", "msg_s1", "msg_3", "msg_3"]);
        // The write's text, the title, the mode, the cost and the duration.
        assert!(items.iter().any(|i| matches!(i,
            Item::Edit(Edit { call, kind: EditKind::Full(body), .. })
            if call == "toolu_3" && body.contains("toKelvin"))));
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::Title { text, .. } if text == "Fix the units test"))
        );
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::Title { text, .. } if text == "Add kelvin conversion"))
        );
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::Mode { mode, .. } if mode == "plan"))
        );
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::Cost { usd, .. } if (*usd - 0.42).abs() < 1e-9))
        );
        assert!(
            items
                .iter()
                .any(|i| matches!(i, Item::TurnDuration { ms: 15500, .. }))
        );
        // The snapshot is ignored, the unknown type is counted by name.
        assert_eq!(unknown, ["queue-wombat"]);
    }

    #[test]
    fn prompts_are_user_text_not_results_meta_or_command_output() {
        let line = |v: &str| serde_json::from_str::<Value>(v).unwrap();
        assert!(prompt_of(&line(r#"{"type":"user","message":{"content":"hi"}}"#)).is_some());
        assert!(
            prompt_of(&line(
                r#"{"type":"user","message":{"content":[{"type":"text","text":"hi"}]}}"#
            ))
            .is_some()
        );
        assert!(
            prompt_of(&line(
                r#"{"type":"user","isMeta":true,"message":{"content":"hi"}}"#
            ))
            .is_none()
        );
        assert!(prompt_of(&line(r#"{"type":"user","message":{"content":"<local-command-stdout>x</local-command-stdout>"}}"#)).is_none());
        assert!(prompt_of(&line(r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"x"}]}}"#)).is_none());
    }

    /// The replies of the items, in order: a message fact with its phase and its sub-agent, or a reply the reader
    /// held with the phase a later line gave it (`?` while none told).
    fn replies(items: &[Item]) -> Vec<String> {
        let mut out = Vec::new();
        for item in items {
            match item {
                Item::Facts { facts, .. } => {
                    for fact in facts {
                        if let Fact::Message {
                            text,
                            phase,
                            subagent,
                            ..
                        } = fact
                        {
                            let who = subagent.as_ref().map(|a| format!(" of {a}"));
                            out.push(format!(
                                "{text}: {}{}",
                                phase.unwrap_or("?"),
                                who.unwrap_or_default()
                            ));
                        }
                    }
                }
                Item::Reply { text, phase, .. } => {
                    out.push(format!("{text}: {}", phase.unwrap_or("?")));
                }
                Item::Steps { parsed } => {
                    for step in &parsed.steps {
                        out.push(format!("step {} {}", step.kind, step.text));
                    }
                }
                _ => {}
            }
        }
        out
    }

    fn assistant(id: &str, blocks: Value) -> Value {
        json!({"type":"assistant","isSidechain":false,"timestamp":"2026-12-17T10:00:02.000Z",
               "message":{"id":id,"role":"assistant","content":blocks}})
    }

    fn says(id: &str, text: &str) -> Value {
        assistant(id, json!([{"type":"text","text":text}]))
    }

    fn calls(id: &str, call: &str) -> Value {
        assistant(
            id,
            json!([{"type":"tool_use","id":call,"name":"Read","input":{"file_path":"/work/repo/a.md"}}]),
        )
    }

    fn lines_of(reader: &mut Reader, lines: &[Value]) -> Vec<Item> {
        lines.iter().flat_map(|l| reader.line(l, 0)).collect()
    }

    /// The hook of a sub-agent's call names it as its file does (docs/desktop.md section 7.10).
    #[test]
    fn a_call_is_told_with_the_subagent_whose_line_it_is() {
        let call = |id: &str| {
            json!({"type":"assistant","message":{"id":id,"role":"assistant","content":[
                {"type":"tool_use","id":id,"name":"Bash","input":{"command":"ls"}}]}})
        };
        let result = |id: &str| {
            json!({"type":"user","message":{"role":"user","content":[
                {"type":"tool_result","tool_use_id":id,"content":"ok"}]}})
        };
        let started = json!({"type":"call-started","toolUseId":"c2","name":"Bash",
            "input":{"command":"ls"}});
        let mut refused = result("c3");
        refused["toolDenialKind"] = json!(BY_PERSON);
        let of = |mut reader: Reader, lines: &[Value]| -> Vec<Option<String>> {
            let mut items = lines_of(&mut reader, lines);
            items.extend(reader.let_go());
            let child = |item| match item {
                Item::Seen { child, .. } => Some(child),
                _ => None,
            };
            items.into_iter().filter_map(child).collect()
        };
        let lines = [
            call("c1"),
            result("c1"),
            call("c2"),
            started,
            result("c2"),
            call("c3"),
            refused,
        ];
        assert_eq!(of(Reader::new().follow(), &lines), [None, None, None]);
        let own = Reader::of_subagent("a1").follow();
        assert_eq!(of(own, &lines), vec![Some("a1".to_owned()); 3]);
        // A line of a sub-agent in the file of the session names it.
        let marked = lines.map(|mut line| {
            line["agentId"] = json!("b2");
            line
        });
        assert_eq!(
            of(Reader::new().follow(), &marked),
            vec![Some("b2".to_owned()); 3]
        );
    }

    #[test]
    fn the_next_line_tells_whether_a_text_was_the_turns_last() {
        let prompt = |text: &str| json!({"type":"user","message":{"role":"user","content":text}});
        let summary = json!({"type":"system","subtype":"stop_hook_summary","hookCount":1});
        let duration = json!({"type":"system","subtype":"turn_duration","durationMs":900});
        let mut reader = Reader::new();
        let items = lines_of(
            &mut reader,
            &[
                prompt("Read a.md"),
                says("msg_1", "I will read a.md first."),
                calls("msg_1", "toolu_1"),
                says("msg_2", "Looking at it now."),
                says("msg_3", "It says hi. Nothing else."),
                summary,
                duration.clone(),
                prompt("Again"),
                says("msg_4", "Still hi."),
                prompt("Once more"),
            ],
        );
        assert_eq!(
            replies(&items),
            [
                // A tool call after it: commentary, before the claim of the tool call's line.
                "I will read a.md first.: commentary",
                "step next I will read a.md first.",
                // More text after it: commentary.
                "Looking at it now.: commentary",
                // The turn ended after it: final, before the done step.
                "It says hi. Nothing else.: final",
                "step done It says hi.",
                // A prompt ends the turn too.
                "Still hi.: final",
                "step done Still hi.",
            ]
        );
        // A line with a text and a tool call is commentary at once; nothing is held.
        let mut reader = Reader::new();
        let items = lines_of(
            &mut reader,
            &[assistant(
                "msg_5",
                json!([{"type":"text","text":"Reading a.md."},
                       {"type":"tool_use","id":"toolu_5","name":"Read","input":{}}]),
            )],
        );
        assert_eq!(
            replies(&items),
            ["step progress Reading a.md.", "Reading a.md.: commentary"]
        );
        assert!(reader.pause().is_empty());
        assert!(reader.end().is_empty());
        // Lines that say nothing about it leave it held: thinking, results, other lines.
        let mut reader = Reader::new();
        let items = lines_of(
            &mut reader,
            &[
                says("msg_6", "Done with a.md."),
                assistant(
                    "msg_7",
                    json!([{"type":"thinking","thinking":"","signature":"s"}]),
                ),
                json!({"type":"file-history-snapshot","messageId":"m","snapshot":{}}),
            ],
        );
        assert!(replies(&items).is_empty(), "{items:?}");
        // The end of an import ends the turn.
        assert_eq!(
            replies(&reader.end()),
            ["Done with a.md.: final", "step done Done with a.md."]
        );
    }

    #[test]
    fn the_end_of_a_turn_is_the_last_item_of_its_line() {
        let ends = |id: &str, stop: &str, blocks: Value| {
            let mut line = assistant(id, blocks);
            line["message"]["stop_reason"] = json!(stop);
            line["message"]["usage"] = json!({"input_tokens": 1, "output_tokens": 2});
            line
        };
        let said = json!([{"type": "text", "text": "Done with a.md."}]);
        let ended = |items: &[Item]| match items.last() {
            Some(Item::Idle { end, .. }) => Some(*end),
            _ => None,
        };
        // The text it held is stored first, with no phase yet: more text of the message can follow.
        let mut reader = Reader::new();
        let items = reader.line(&ends("msg_1", "end_turn", said.clone()), 0);
        assert_eq!(ended(&items), Some(End::Done));
        assert_eq!(replies(&items), ["Done with a.md.: ?"]);
        assert!(reader.pause().is_empty());
        let items = reader.line(&ends("msg_1", "end_turn", said.clone()), 0);
        assert_eq!(replies(&items)[0], "Done with a.md.: commentary");
        assert_eq!(ended(&items), Some(End::Done));

        // The person stops a turn: what was said before is no final message.
        let stop = "[Request interrupted by user for tool use]";
        for content in [json!(stop), json!([{"type": "text", "text": stop}])] {
            let mut reader = Reader::new();
            reader.line(&says("msg_2", "Reading b.md next."), 0);
            let line = json!({"type": "user", "message": {"role": "user", "content": content}});
            let items = reader.line(&line, 0);
            assert_eq!(ended(&items), Some(End::Interrupted));
            assert_eq!(replies(&items), ["Reading b.md next.: commentary"]);
        }

        // A command that waited for an edit without a result comes first, whatever ends the turn.
        let mut error = says("msg_e", "API Error: overloaded");
        error["isApiErrorMessage"] = json!(true);
        for (line, end) in [
            (ends("msg_5", "end_turn", said.clone()), End::Done),
            (
                json!({"type": "user", "message": {"role": "user", "content": stop}}),
                End::Interrupted,
            ),
            (error, End::Failed),
        ] {
            let mut reader = Reader::new();
            let asks = assistant(
                "msg_4",
                json!([
                    {"type": "tool_use", "id": "e", "name": "Edit", "input":
                        {"file_path": "/work/a.md", "old_string": "a", "new_string": "b"}},
                    {"type": "tool_use", "id": "b", "name": "Bash", "input":
                        {"command": "npm test"}}
                ]),
            );
            let items = reader.line(&asks, 0);
            assert!(
                !facts(&items)
                    .iter()
                    .any(|f| matches!(f, Fact::Command { .. }))
            );
            assert!(reader.waits());
            let items = reader.line(&line, 0);
            assert!(
                matches!(&items[0], Item::Facts { facts, .. }
                    if matches!(&facts[0], Fact::Command { call, .. } if call == "b")),
                "{line}"
            );
            assert_eq!(ended(&items), Some(end), "{line}");
            assert!(!reader.waits());
        }

        // These end no turn: a tool call, a stop that Claude Code goes on after, a subagent.
        let call = json!([{"type": "tool_use", "id": "t", "name": "Read", "input": {}}]);
        let mut side = ends("msg_3", "end_turn", said.clone());
        side["isSidechain"] = json!(true);
        for line in [
            ends("msg_3", "stop_sequence", call),
            ends("msg_3", "max_tokens", said.clone()),
            ends("msg_3", "pause_turn", said.clone()),
            ends("msg_3", "tool_use", said),
            says("msg_3", "Nothing says why it stopped."),
            side,
        ] {
            assert_eq!(ended(&Reader::new().line(&line, 0)), None, "{line}");
        }
    }

    #[test]
    fn a_pass_that_ends_on_a_text_stores_it_without_a_phase_until_a_line_tells() {
        let mut reader = Reader::new();
        let items = lines_of(&mut reader, &[says("msg_1", "It says hi.")]);
        assert!(replies(&items).is_empty());
        let paused = reader.pause();
        assert!(
            matches!(paused.as_slice(), [Item::Reply { id, phase: None, .. }] if id == "msg_1"),
            "{paused:?}"
        );
        // Once only, and still held: the next line decides.
        assert!(reader.pause().is_empty());
        let items = lines_of(
            &mut reader,
            &[json!({"type":"system","subtype":"turn_duration","durationMs":900})],
        );
        assert_eq!(
            replies(&items),
            ["It says hi.: final", "step done It says hi."]
        );
        // A held text that a tool call follows is commentary.
        let mut reader = Reader::new();
        lines_of(&mut reader, &[says("msg_2", "Reading b.md next.")]);
        reader.pause();
        let items = lines_of(&mut reader, &[calls("msg_2", "toolu_2")]);
        assert_eq!(
            replies(&items),
            [
                "Reading b.md next.: commentary",
                "step next Reading b.md next."
            ]
        );
    }

    #[test]
    fn a_subagents_text_and_a_text_without_an_id_are_not_held() {
        let mut reader = Reader::new();
        let side = |id: &str, text: &str| {
            let mut line = says(id, text);
            line["isSidechain"] = json!(true);
            line
        };
        let mut named = side("msg_n", "It has a name.");
        named["agentId"] = json!("a1");
        let task = assistant(
            "msg_t",
            json!([{"type":"tool_use","id":"toolu_task","name":"Task",
                "input":{"description":"Look","prompt":"Look","subagent_type":"Explore"}}]),
        );
        let mut plain = says("x", "No ID here.");
        plain["message"].as_object_mut().unwrap().remove("id");
        let items = lines_of(
            &mut reader,
            &[
                side("msg_s", "The subagent found it."),
                named,
                plain,
                task,
                side("msg_o", "Its call is known."),
            ],
        );
        assert_eq!(
            replies(&items),
            [
                "The subagent found it.: commentary of sidechain",
                "It has a name.: commentary of a1",
                "No ID here.: commentary",
                "Its call is known.: commentary of toolu_task"
            ]
        );
        assert!(reader.pause().is_empty());
    }

    /// A hook document of Claude Code for the journal.
    fn hook(
        at: i64,
        phase: &str,
        cwd: &std::path::Path,
        payload: Value,
    ) -> crate::journal::SpoolDoc {
        let mut payload = payload;
        payload["session_id"] = json!("s1");
        payload["cwd"] = json!(cwd);
        serde_json::from_value(json!({
            "v": 1, "source": "claude-code", "phase": phase, "at": at, "cwd": cwd,
            "pid": 1, "payload": payload, "files": []
        }))
        .unwrap()
    }

    #[test]
    fn c2_a_transcript_of_a_session_the_hooks_reported_adds_nothing_twice() {
        use crate::journal::Journal;
        let dir = tempfile::tempdir().unwrap();
        let repo = std::fs::canonicalize(dir.path()).unwrap().join("units");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::write(
            repo.join(".git/HEAD"),
            "ref: refs/heads/main
",
        )
        .unwrap();
        let mut j = Journal::memory().unwrap();
        j.open_workspace(repo.to_str().unwrap()).unwrap();
        // The time of the transcript's first prompt: 2026-12-17T10:00:00Z.
        let at = 1_797_501_600_000;
        // The hooks saw the prompt and the failing command, without its exit code.
        j.ingest_document(
            &hook(at, "post", &repo, json!({"hook_event_name":"UserPromptSubmit","prompt":"Fix the failing test in src/units.js"})),
            None,
        )
        .unwrap();
        for (phase, name, extra) in [
            ("pre", "PreToolUse", json!({})),
            (
                "post",
                "PostToolUseFailure",
                json!({"error": "fail: expected 32"}),
            ),
        ] {
            let mut payload = json!({"hook_event_name": name, "tool_name": "Bash",
                "tool_input": {"command": "npm test"}, "tool_use_id": "toolu_1"});
            for (k, v) in extra.as_object().unwrap() {
                payload[k] = v.clone();
            }
            j.ingest_document(&hook(at + 2_000, phase, &repo, payload), None)
                .unwrap();
        }
        let count = |j: &Journal, sql: &str| -> i64 {
            j.db_for_tests().query_row(sql, [], |r| r.get(0)).unwrap()
        };
        let commands = count(&j, "SELECT COUNT(*) FROM events WHERE kind='command'");
        let prompts = count(&j, "SELECT COUNT(*) FROM events WHERE kind='prompt'");
        assert_eq!((commands, prompts), (1, 1));
        let session: i64 = j
            .db_for_tests()
            .query_row("SELECT id FROM sessions LIMIT 1", [], |r| r.get(0))
            .unwrap();

        // The hook's failure text carried no exit code.
        let hooked: String = j
            .db_for_tests()
            .query_row("SELECT detail FROM events WHERE kind='command'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let hooked: Value = serde_json::from_str(&hooked).unwrap();
        assert!(hooked["exitCode"].is_null(), "{hooked}");
        // The transcript says the same, with the exit code.
        let text = SYNTHETIC.replace("/work/units", &repo.to_string_lossy().replace('\\', "\\\\"));
        let (items, _) = read(&text);
        let ctx = crate::transcript::apply::Context::default();
        crate::transcript::apply::apply(&mut j, session, items, &ctx).unwrap();
        assert_eq!(
            count(&j, "SELECT COUNT(*) FROM events WHERE kind='command'"),
            1
        );
        assert_eq!(
            count(
                &j,
                "SELECT COUNT(*) FROM events WHERE kind='prompt' AND summary LIKE '%Fix the failing%'"
            ),
            1
        );
        let detail: String = j
            .db_for_tests()
            .query_row("SELECT detail FROM events WHERE kind='command'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let detail: Value = serde_json::from_str(&detail).unwrap();
        assert_eq!(detail["exitCode"], 1, "{detail}");
        // Applying the same items again changes nothing.
        let before = count(&j, "SELECT COUNT(*) FROM events");
        let (items, _) = read(&text);
        crate::transcript::apply::apply(&mut j, session, items, &ctx).unwrap();
        assert_eq!(count(&j, "SELECT COUNT(*) FROM events"), before);
    }
}
