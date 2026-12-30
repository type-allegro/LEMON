//! The output of one command, read from the record of its conversation when somebody asks for it
//! (docs/inside.md section 10). The host keeps none. A record of any size is read pass by pass, and of its
//! lines only those that name the command are looked at.
//!
//! | Agent       | The output                                     | The exit code                    | How long it ran                             |
//! | ----------- | ---------------------------------------------- | -------------------------------- | ------------------------------------------- |
//! | Claude Code | `stdout` and `stderr` of the result, else its   | 0, or `Exit code N` of a failure; | from the line `call-started` to the result   |
//! |             | text; none of a command in the background      | none where that is not said      |                                             |
//! | Codex       | `aggregated_output` of the item                | `exit_code`                      | `duration`                                  |
//! | Cursor      | none: the record only names the command        | none                             | none                                        |
use super::{
    Env, Reader, called, import,
    item::{Item, line_time},
    tail::{self, Position},
};
use crate::{
    api::ApiResult,
    app::store,
    journal::{Journal, internal},
    session::{Fact, background},
};
use serde::Serialize;
use serde_json::Value;
use std::{
    io,
    path::{Path, PathBuf},
    time::Instant,
};

/// So much of the end of an output is told.
pub const MOST: usize = 256 * 1024;
/// A line that begins within so many bytes behind the cut is where the text begins.
const NEAR: usize = 4 * 1024;
/// What Claude Code tells its model of a command that wrote nothing.
const WROTE_NOTHING: &str = "(Bash completed with no output)";

/// `Output` of `shared/app.ts`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Output {
    /// `None` where the record does not have it.
    pub command: Option<String>,
    /// The end of what it wrote, `None` where the record has no output.
    pub text: Option<String>,
    /// How many bytes of the output stand before the text.
    pub before: usize,
    pub exit: Option<i64>,
    /// How long it ran, in milliseconds.
    pub took: Option<i64>,
}

impl Output {
    /// Takes the end of what the command wrote.
    pub fn wrote(&mut self, all: &str) {
        self.before = begins(all);
        self.text = Some(all[self.before..].to_owned());
    }
}

/// Where the part of an output begins that is told: at a line where one is near, and never inside a
/// letter.
fn begins(all: &str) -> usize {
    let Some(from) = all.len().checked_sub(MOST).filter(|from| *from > 0) else {
        return 0;
    };
    let near = &all.as_bytes()[from - 1..from + NEAR];
    match near.iter().position(|byte| *byte == b'\n') {
        Some(at) => from + at,
        None => all.ceil_char_boundary(from),
    }
}

/// Why a record says nothing of a command.
#[derive(Debug)]
pub enum Unread {
    /// The record is not there.
    Gone,
    /// The time was over before its end.
    Late,
    System,
}

impl From<io::Error> for Unread {
    fn from(error: io::Error) -> Unread {
        match error.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => Unread::Gone,
            _ => Unread::System,
        }
    }
}

/// The files that hold what a session did: its own record and those of its sub-agents.
pub fn files(j: &Journal, session: i64) -> ApiResult<Vec<PathBuf>> {
    let known: Vec<PathBuf> = {
        let sql = "SELECT path FROM transcripts WHERE session=?1 ORDER BY length(path), path";
        let mut read = j.db().prepare_cached(sql).map_err(internal)?;
        let rows = read.query_map([session], |row| row.get::<_, String>(0));
        let paths = rows.and_then(Iterator::collect::<Result<Vec<_>, _>>);
        paths
            .map_err(internal)?
            .into_iter()
            .map(Into::into)
            .collect()
    };
    if known.iter().any(|path| path.is_file()) {
        return Ok(known);
    }
    // One that was not read yet, or that lies somewhere else by now.
    let brief = j.session_brief(session)?;
    let Some(agent) = &brief.agent_session else {
        return Ok(known);
    };
    let env = Env::current();
    let call = store::called(j.db(), &brief.actor, agent).map_err(internal)?;
    let found = match &call {
        Some(call) => (call.transcript.as_ref().map(PathBuf::from))
            .filter(|path| path.is_file())
            .or_else(|| called::find_called(&env, call)),
        None => import::find(
            &env,
            &brief.actor,
            agent,
            &brief.cwd,
            &brief.root,
            brief.updated,
        ),
    };
    Ok(found.map_or(known, |path| vec![path]))
}

/// What the record at `path` has of the command that `calls` name in it, `None` when it does not have the
/// command. One that is there without a result has nothing but its text.
pub fn read(
    path: &Path,
    tool: &str,
    calls: &[String],
    until: Instant,
) -> Result<Option<Output>, Unread> {
    let mut position = Position::default();
    let mut search = Search::new(path, tool, calls);
    loop {
        if Instant::now() >= until {
            return Err(Unread::Late);
        }
        let pass = tail::read(path, &mut position)?;
        if pass.rewound {
            search = Search::new(path, tool, calls);
        }
        for (number, line) in &pass.lines {
            if search.line(*number, line) {
                return Ok(Some(search.output));
            }
        }
        if !pass.more {
            return Ok(search.found.then_some(search.output));
        }
    }
}

struct Search<'a> {
    calls: &'a [String],
    /// The lines of Cursor have no names: a call is known by its line and its place there.
    places: Vec<(i64, usize)>,
    reader: Option<Reader>,
    output: Output,
    found: bool,
    /// When the command began to run, where a line says it.
    began: Option<i64>,
}

fn text<'v>(value: &'v Value, key: &str) -> Option<&'v str> {
    value.get(key)?.as_str()
}

impl<'a> Search<'a> {
    fn new(path: &Path, tool: &str, calls: &'a [String]) -> Search<'a> {
        let place = |call: &String| {
            let (line, index) = call.strip_prefix("cursor-")?.split_once('-')?;
            Some((line.parse().ok()?, index.parse().ok()?))
        };
        let is_cursor = tool == "cursor";
        Search {
            calls,
            places: match is_cursor {
                true => calls.iter().filter_map(place).collect(),
                false => Vec::new(),
            },
            reader: Reader::following(tool, path).filter(|_| !is_cursor),
            output: Output::default(),
            found: false,
            began: None,
        }
    }

    fn is(&self, call: &str) -> bool {
        self.calls.iter().any(|known| known == call)
    }

    /// Whether the line can be about the command. Of the commands of one script of Codex the record names
    /// only the script: `call#1`.
    fn names(&self, line: &str) -> bool {
        let of_script = |call: &str| {
            call.split('#')
                .next()
                .is_some_and(|name| line.contains(name))
        };
        self.calls.iter().any(|call| of_script(call))
    }

    /// Takes in a line. `true` once nothing more is to come.
    fn line(&mut self, number: i64, line: &str) -> bool {
        let place = self.places.iter().find(|(at, _)| *at == number).copied();
        if place.is_none() && (self.reader.is_none() || !self.names(line)) {
            return false;
        }
        let Ok(line) = serde_json::from_str::<Value>(line) else {
            return false;
        };
        if let Some((_, index)) = place {
            let call = &line["message"]["content"][index];
            self.output.command = text(&call["input"], "command").map(str::to_owned);
            self.found = self.output.command.is_some();
            return self.found;
        }
        if text(&line, "type") == Some("call-started")
            && text(&line, "toolUseId").is_some_and(|call| self.is(call))
        {
            self.began = line_time(&line);
            return false;
        }
        let items = match &mut self.reader {
            Some(reader) => reader.line(&line, number, 0),
            None => return false,
        };
        let mut is_over = false;
        for item in items {
            let Item::Facts { facts, .. } = item else {
                continue;
            };
            for fact in facts {
                is_over |= self.fact(fact, &line);
            }
        }
        is_over
    }

    fn fact(&mut self, fact: Fact, line: &Value) -> bool {
        match fact {
            Fact::Command { call, command, .. } if self.is(&call) => {
                self.found = true;
                self.output.command.get_or_insert(command);
                false
            }
            Fact::CommandEnd {
                call,
                exit,
                duration,
                declined,
                ..
            } if self.is(&call) => {
                self.found = true;
                self.output.exit = exit;
                self.output.took = duration.or_else(|| self.ran_until(line));
                let result = line.get("toolUseResult");
                if background::goes_on(result) {
                    self.output.took = None;
                    return false;
                }
                if !declined && let Some(all) = written(line, &call) {
                    self.output.wrote(&all);
                }
                true
            }
            _ => false,
        }
    }

    /// How long the command ran that this line of Claude Code tells the end of. A line that the agent was
    /// told of its end stands there later than the end.
    fn ran_until(&self, line: &Value) -> Option<i64> {
        let ended = result_in(line).is_some() || background::queued(line).is_some();
        let took = line_time(line)? - self.began?;
        (ended && took >= 0).then_some(took)
    }
}

/// The result of a tool in a line of Claude Code: a line has one.
fn result_in(line: &Value) -> Option<&Value> {
    let blocks = line.get("message")?.get("content")?.as_array()?;
    let mut results = blocks.iter();
    results.find(|block| text(block, "type") == Some("tool_result"))
}

/// All that a command wrote, in the line that tells its end.
fn written(line: &Value, call: &str) -> Option<String> {
    let item = &line["payload"]["item"];
    if text(item, "id") == Some(call) {
        return text(item, "aggregated_output").map(str::to_owned);
    }
    let result = result_in(line)?;
    let kept = line.get("toolUseResult").unwrap_or(&Value::Null);
    if kept["isImage"] == true {
        return None;
    }
    if let Some(out) = text(kept, "stdout") {
        let errors = text(kept, "stderr").unwrap_or("");
        let between = if out.is_empty() || errors.is_empty() || out.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        return Some(format!("{out}{between}{errors}"));
    }
    let told = match result.get("content")? {
        Value::String(told) => told.clone(),
        Value::Array(blocks) => {
            let texts: Vec<&str> = blocks.iter().filter_map(|b| text(b, "text")).collect();
            if texts.is_empty() && !blocks.is_empty() {
                return None;
            }
            texts.join("\n")
        }
        _ => return None,
    };
    if told == WROTE_NOTHING {
        return Some(String::new());
    }
    // The first line of a failure is the exit code, which is told beside the text.
    Some(match told.split_once('\n').unwrap_or((&told, "")) {
        (first, rest) if first.starts_with("Exit code ") && result["is_error"] == true => {
            rest.to_owned()
        }
        _ => told,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, time::Duration};

    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(30)
    }

    fn record(lines: &[Value]) -> tempfile::NamedTempFile {
        let file = tempfile::NamedTempFile::new().unwrap();
        let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
        fs::write(file.path(), text).unwrap();
        file
    }

    fn at(second: u32) -> String {
        format!("2026-12-17T12:00:{second:02}.000Z")
    }

    fn command(call: &str, command: &str, second: u32) -> Value {
        json!({ "type": "assistant", "uuid": call, "timestamp": at(second), "message": {
            "id": call, "role": "assistant", "content": [
                { "type": "tool_use", "id": call, "name": "Bash", "input": { "command": command } }]}})
    }

    fn result(call: &str, content: Value, kept: Value, second: u32) -> Value {
        json!({ "type": "user", "uuid": format!("{call}-end"), "timestamp": at(second),
            "message": { "role": "user", "content": [
                { "type": "tool_result", "tool_use_id": call, "content": content, "is_error": false }]},
            "toolUseResult": kept })
    }

    fn of(file: &tempfile::NamedTempFile, tool: &str, call: &str) -> Option<Output> {
        read(file.path(), tool, &[call.to_owned()], soon()).unwrap()
    }

    #[test]
    fn a_long_text_begins_at_a_line_that_is_near_or_at_a_letter() {
        assert_eq!(begins(""), 0);
        assert_eq!(begins(&"a".repeat(MOST)), 0);
        assert_eq!(begins(&"a".repeat(MOST + 1)), 1);
        // The cut is at a line already.
        let line = format!("one\n{}", "a".repeat(MOST));
        assert_eq!(begins(&line), 4);
        let near = format!("{}\n{}", "a".repeat(100), "b".repeat(MOST - 50));
        assert_eq!(begins(&near), 101);
        // Too much would be lost up to that line.
        let far = format!(
            "{}\n{}",
            "a".repeat(NEAR + 100),
            "b".repeat(MOST - NEAR - 50)
        );
        assert_eq!(begins(&far), far.len() - MOST);
        // Four bytes each: the cut goes on to the next letter.
        let letters = format!("{}a", "🍋".repeat(MOST / 4));
        assert_eq!(begins(&letters), 4);
    }

    #[test]
    fn a_command_in_the_background_has_its_exit_code_and_no_output() {
        let started = json!({ "stdout": "", "stderr": "", "backgroundTaskId": "b1" });
        let told = "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n\
                    <status>failed</status>\n<summary>Background command \"Serve\" failed with exit \
                    code 2</summary>\n</task-notification>";
        let mut lines = vec![
            command("toolu_1", "npm run serve", 1),
            json!({ "type": "call-started", "toolUseId": "toolu_1", "timestamp": at(2) }),
            result(
                "toolu_1",
                json!("Command running in background with ID: b1"),
                started,
                3,
            ),
        ];
        let runs = Output {
            command: Some("npm run serve".to_owned()),
            ..Output::default()
        };
        assert_eq!(
            of(&record(&lines), "claude-code", "toolu_1"),
            Some(runs.clone())
        );
        lines.push(json!({ "type": "queue-operation", "operation": "enqueue",
            "timestamp": at(42), "content": told }));
        let over = Output {
            exit: Some(2),
            took: Some(40_000),
            ..runs
        };
        assert_eq!(of(&record(&lines), "claude-code", "toolu_1"), Some(over));
    }

    #[test]
    fn a_result_without_the_kept_output_is_read_from_its_text() {
        let blocks = json!([{ "type": "text", "text": "one" }, { "type": "text", "text": "two" }]);
        let image = json!([{ "type": "image", "source": {} }]);
        let lines = [
            command("toolu_1", "ls", 1),
            result("toolu_1", blocks, Value::Null, 2),
            command("toolu_2", "shot", 3),
            result("toolu_2", image, Value::Null, 4),
        ];
        let file = record(&lines);
        let text = |call: &str| of(&file, "claude-code", call).unwrap().text;
        assert_eq!(text("toolu_1").as_deref(), Some("one\ntwo"));
        assert_eq!(text("toolu_2"), None);
        assert_eq!(of(&file, "claude-code", "toolu_3"), None);
    }

    #[test]
    fn a_command_of_codex_that_was_refused_wrote_nothing() {
        let item = json!({ "type": "CommandExecution", "id": "exec-1", "status": "declined",
            "command": ["/bin/sh", "-lc", "rm list"], "aggregated_output": "", "exit_code": null });
        let line = json!({ "type": "event_msg", "timestamp": at(1),
            "payload": { "type": "item_completed", "item": item } });
        let output = of(&record(&[line]), "codex", "exec-1").unwrap();
        assert_eq!((output.text, output.exit), (None, None));
        assert_eq!(output.command.as_deref(), Some("rm list"));
    }

    #[test]
    fn the_record_of_cursor_has_the_command_alone() {
        let call = |command: &str| json!({ "type": "tool_use", "name": "Shell", "input": { "command": command } });
        let lines = [
            json!({ "role": "user", "message": { "content": [] } }),
            json!({ "role": "assistant", "message": { "content": [call("ls"), call("npm test")] } }),
        ];
        let named = Output {
            command: Some("npm test".to_owned()),
            ..Output::default()
        };
        let file = record(&lines);
        assert_eq!(of(&file, "cursor", "cursor-1-1"), Some(named));
        assert_eq!(of(&file, "cursor", "cursor-1-2"), None);
        assert_eq!(of(&file, "cursor", "cursor-7-0"), None);
    }

    #[test]
    fn a_record_that_is_gone_or_takes_too_long_is_not_read() {
        let file = record(&[command("toolu_1", "ls", 1)]);
        let calls = ["toolu_1".to_owned()];
        let late = read(file.path(), "claude-code", &calls, Instant::now());
        assert!(matches!(late, Err(Unread::Late)), "{late:?}");
        let gone = read(&file.path().join("none"), "claude-code", &calls, soon());
        assert!(matches!(gone, Err(Unread::Gone)), "{gone:?}");
    }

    /// More than three passes lie before the command, and lines that only have its name in their text.
    #[test]
    fn a_large_record_is_read_to_the_command() {
        let filler = json!({ "type": "assistant", "text": "x".repeat(1024 * 1024) });
        let mut lines = vec![json!({ "type": "summary", "text": "toolu_1" }); 3];
        lines.extend(vec![filler; 14]);
        lines.push(command("toolu_1", "ls", 1));
        lines.push(result(
            "toolu_1",
            json!("one"),
            json!({ "stdout": "one", "stderr": "" }),
            2,
        ));
        let output = of(&record(&lines), "claude-code", "toolu_1").unwrap();
        assert_eq!(
            (output.text.as_deref(), output.exit),
            (Some("one"), Some(0))
        );
    }
}
