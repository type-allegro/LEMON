//! What an approval shows (docs/extension.md section 8.1): the kind, the title, and the detail of a
//! Claude Code permission check or a Codex server request, with the files and the unified diff of
//! an edit.
use super::{
    reads,
    rules::{self, Request},
};
use crate::coded::Coded;
use crate::journal::Note;
use serde_json::{Map, Value, json};
use similar::{ChangeTag, TextDiff};
use std::path::{Path, PathBuf};

/// The longest file the host reads to compute a Claude Code edit's diff.
const MAX_FILE: u64 = 2 * 1024 * 1024;
/// The longest diff an approval keeps.
const MAX_DIFF: usize = 256 * 1024;
/// The longest command a title shows.
const TITLE_COMMAND: usize = 160;

/// A request, described.
#[derive(Debug, Clone)]
pub struct Described {
    pub kind: &'static str,
    pub tool_name: String,
    pub title: Coded,
    /// `Approval.detail`.
    pub detail: Value,
    /// What the rules look at (`agent` and `session` are filled by the caller).
    pub request: Request,
    /// The agent's ID of the call: `tool_use_id` or the Codex `itemId`.
    pub call: Option<String>,
    /// What risk detection reads (section 16): the input, the working folder and the absolute
    /// paths of the files an edit changes.
    pub risk_input: Value,
    pub risk_cwd: Option<String>,
    pub risk_files: Vec<String>,
}

/// One file of an edit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStat {
    pub path: String,
    pub added: usize,
    pub removed: usize,
    pub new_file: bool,
}

/// `path`, with forward slashes, without its `.` and `..` parts: `src/../../x` leaves the tree it
/// begins with, whatever it is written as.
fn without_dots(path: &str) -> String {
    if !path.split('/').any(|part| part == "." || part == "..") {
        return path.to_owned();
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "." => {}
            ".." if parts.last().is_some_and(|p| {
                !p.is_empty() && *p != ".." && !(parts.len() == 1 && p.ends_with(':'))
            }) =>
            {
                parts.pop();
            }
            // Above the root there is nothing.
            ".." if path.starts_with('/') || path.as_bytes().get(1) == Some(&b':') => {}
            _ => parts.push(part),
        }
    }
    parts.join("/")
}

/// A path with forward slashes, relative to `tree` when it is inside it.
pub fn relative(tree: &Path, path: &str) -> String {
    // Forward slashes, without Windows' verbatim prefix (`\\?\C:\…`).
    let plain = |text: &str| {
        let text = text.replace('\\', "/");
        match text.strip_prefix("//?/") {
            Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_owned(),
            _ => text,
        }
    };
    let path = without_dots(&plain(path));
    let tree = plain(&tree.to_string_lossy());
    let tree = tree.trim_end_matches('/');
    if tree.is_empty() {
        return path;
    }
    let inside = if cfg!(windows) {
        path.len() > tree.len()
            && path.is_char_boundary(tree.len())
            && path[..tree.len()].eq_ignore_ascii_case(tree)
    } else {
        path.starts_with(tree)
    };
    match inside.then(|| &path[tree.len()..]) {
        Some(rest) if rest.starts_with('/') => rest.trim_start_matches('/').to_owned(),
        _ => path,
    }
}

fn absolute(tree: &Path, cwd: Option<&str>, path: &str) -> PathBuf {
    let given = Path::new(path);
    if given.is_absolute() {
        given.to_path_buf()
    } else {
        cwd.map_or_else(|| tree.to_path_buf(), PathBuf::from)
            .join(given)
    }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn first_line(text: &str) -> &str {
    text.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
}

/// The input of a tool, with long strings cut, for `detail.input`.
fn trimmed(input: &Value) -> Value {
    fn go(value: &Value, depth: usize) -> Value {
        match value {
            Value::String(s) => Value::String(cut(s, 2000)),
            Value::Array(list) if depth < 4 => {
                Value::Array(list.iter().take(50).map(|v| go(v, depth + 1)).collect())
            }
            Value::Object(map) if depth < 4 => Value::Object(
                map.iter()
                    .take(50)
                    .map(|(k, v)| (k.clone(), go(v, depth + 1)))
                    .collect(),
            ),
            Value::Array(_) | Value::Object(_) => Value::String(cut(&value.to_string(), 2000)),
            other => other.clone(),
        }
    }
    go(input, 0)
}

fn reason(text: Option<&str>) -> Option<Value> {
    text.map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| json!({ "text": cut(t, 2000), "provenance": "claim" }))
}

fn files_json(files: &[FileStat]) -> Value {
    Value::Array(
        files
            .iter()
            .map(|f| json!({ "path": f.path, "added": f.added, "removed": f.removed }))
            .collect(),
    )
}

// ---------------------------------------------------------------------------- titles

fn title_run(command: &str) -> Coded {
    let command = cut(first_line(command), TITLE_COMMAND);
    crate::coded!(
        "approval.title.run",
        json!({ "command": command }),
        format!("Run {command}")
    )
}

fn title_command(command: &str, notes: &[Note]) -> Coded {
    let flat = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    match notes {
        [] => title_run(command),
        [note] => {
            let key = cut(&flat(&note.key), 100);
            let value = cut(&flat(&note.value), TITLE_COMMAND - key.chars().count() - 3);
            crate::coded!(
                "approval.title.note",
                json!({ "key": key, "value": value }),
                format!("Note assumption: {key} = {value}")
            )
        }
        many => {
            let count = many.len();
            let keys = cut(
                &many
                    .iter()
                    .map(|note| flat(&note.key))
                    .collect::<Vec<_>>()
                    .join(", "),
                TITLE_COMMAND,
            );
            crate::coded!(
                "approval.title.notes",
                json!({ "count": count, "keys": keys }),
                format!(
                    "Note {}: {keys}",
                    crate::coded::counted(count as i64, "assumption", "assumptions")
                )
            )
        }
    }
}

fn title_use(tool: &str) -> Coded {
    crate::coded!(
        "approval.title.use",
        json!({ "tool": tool }),
        format!("Use {tool}")
    )
}

fn title_edit(files: &[FileStat]) -> Coded {
    match files {
        [] => crate::coded!("approval.title.changes", json!({}), "Edit files"),
        [one] if one.new_file => {
            let count = one.added;
            let lines = if count == 1 { "line" } else { "lines" };
            crate::coded!(
                "approval.title.write",
                json!({ "path": one.path, "count": count }),
                format!("Write {} (new file, {count} {lines})", one.path)
            )
        }
        [one] => crate::coded!(
            "approval.title.edit",
            json!({ "path": one.path, "added": one.added, "removed": one.removed }),
            format!("Edit {} (+{} \u{2212}{})", one.path, one.added, one.removed)
        ),
        many => {
            let count = many.len();
            crate::coded!(
                "approval.title.files",
                json!({ "count": count }),
                format!(
                    "Edit {}",
                    crate::coded::counted(count as i64, "file", "files")
                )
            )
        }
    }
}

fn title_network(host: Option<&str>) -> Coded {
    match host.filter(|h| !h.is_empty()) {
        Some(host) => crate::coded!(
            "approval.title.network",
            json!({ "host": host }),
            format!("Allow network access to {host}")
        ),
        None => crate::coded!(
            "approval.title.networkAny",
            json!({}),
            "Allow network access"
        ),
    }
}

// ---------------------------------------------------------------------------- diffs

/// A file in the header of a diff: `a/src/x.ts`, or the whole path of a file outside the tree.
fn named(side: &str, path: &str) -> String {
    if path.starts_with('/') || path.as_bytes().get(1) == Some(&b':') {
        path.to_owned()
    } else {
        format!("{side}/{path}")
    }
}

/// The files and unified diff of `old` becoming `new`.
fn diff_of(path: &str, old: Option<&str>, new: &str) -> (FileStat, String) {
    let before = old.unwrap_or("");
    let diff = TextDiff::from_lines(before, new);
    let (mut added, mut removed) = (0, 0);
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    let from = if old.is_some() {
        named("a", path)
    } else {
        "/dev/null".to_owned()
    };
    let text = diff
        .unified_diff()
        .context_radius(3)
        .header(&from, &named("b", path))
        .to_string();
    (
        FileStat {
            path: path.to_owned(),
            added,
            removed,
            new_file: old.is_none(),
        },
        text,
    )
}

fn read_text(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return None;
    }
    std::fs::read_to_string(path).ok()
}

fn lines(text: &str) -> usize {
    text.lines().count()
}

/// `old` with each edit applied in order, or `None` when an edit's text is not in the file.
fn apply_edits(old: &str, edits: &[(String, String, bool)]) -> Option<String> {
    let mut text = old.to_owned();
    for (from, to, all) in edits {
        if from.is_empty() || !text.contains(from.as_str()) {
            return None;
        }
        text = if *all {
            text.replace(from.as_str(), to)
        } else {
            text.replacen(from.as_str(), to, 1)
        };
    }
    Some(text)
}

fn edit_of(value: &Value) -> (String, String, bool) {
    (
        value["old_string"].as_str().unwrap_or("").to_owned(),
        value["new_string"].as_str().unwrap_or("").to_owned(),
        value["replace_all"].as_bool().unwrap_or(false),
    )
}

/// The file, its counts and diff of a Claude Code edit tool, computed from the input and the file
/// on disk.
fn claude_edit(
    tool: &str,
    input: &Value,
    tree: &Path,
    cwd: Option<&str>,
) -> Option<(FileStat, Option<String>, String)> {
    let path = input["file_path"]
        .as_str()
        .or_else(|| input["notebook_path"].as_str())?;
    let full = absolute(tree, cwd, path);
    let shown = relative(tree, &full.to_string_lossy());
    let old = read_text(&full);
    let full_text = full.to_string_lossy().into_owned();
    match tool {
        "Write" => {
            let content = input["content"].as_str().unwrap_or("");
            let (stat, diff) = diff_of(&shown, old.as_deref(), content);
            Some((stat, Some(diff), full_text))
        }
        "Edit" | "MultiEdit" => {
            let edits: Vec<(String, String, bool)> = if tool == "Edit" {
                vec![edit_of(input)]
            } else {
                input["edits"]
                    .as_array()
                    .map(|list| list.iter().map(edit_of).collect())
                    .unwrap_or_default()
            };
            match old
                .as_deref()
                .and_then(|o| apply_edits(o, &edits).map(|n| (o, n)))
            {
                Some((before, after)) => {
                    let (stat, diff) = diff_of(&shown, Some(before), &after);
                    Some((stat, Some(diff), full_text))
                }
                None => {
                    let added = edits.iter().map(|e| lines(&e.1)).sum();
                    let removed = edits.iter().map(|e| lines(&e.0)).sum();
                    let stat = FileStat {
                        path: shown,
                        added,
                        removed,
                        new_file: false,
                    };
                    Some((stat, None, full_text))
                }
            }
        }
        _ => {
            let added = lines(input["new_source"].as_str().unwrap_or(""));
            let stat = FileStat {
                path: shown,
                added,
                removed: 0,
                new_file: false,
            };
            Some((stat, None, full_text))
        }
    }
}

/// Counts of a hunk text: lines that start with `+` or `-`, without the file headers.
fn hunk_counts(diff: &str) -> (usize, usize) {
    let (mut added, mut removed) = (0, 0);
    for line in diff.lines() {
        if line.starts_with("+++") || line.starts_with("---") {
            continue;
        }
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

fn cap(diff: String) -> String {
    if diff.len() <= MAX_DIFF {
        return diff;
    }
    let mut end = MAX_DIFF;
    while !diff.is_char_boundary(end) {
        end -= 1;
    }
    diff[..end].to_owned()
}

// ---------------------------------------------------------------------------- Claude Code

const EDIT_TOOLS: &[&str] = &["Write", "Edit", "MultiEdit", "NotebookEdit"];

/// A permission check of Claude Code (section 8.2): `tool_name` and `input`. `root` is the host's
/// folder, which holds the program a note is written with.
pub fn claude(
    root: &Path,
    tool_name: &str,
    input: &Value,
    tree: &Path,
    cwd: Option<&str>,
) -> Described {
    let mut detail = Map::new();
    let mut request = Request {
        tool_name: tool_name.to_owned(),
        ..Request::default()
    };
    let mut risk_files = Vec::new();
    let (kind, title) = if tool_name == "Bash" {
        let command = input["command"].as_str().unwrap_or("").to_owned();
        let notes = rules::command_notes(&command, false, root).unwrap_or_default();
        request.note_only = notes.len() == 1;
        let words = rules::command_words(&command);
        request.writes = rules::writes_file(&command);
        request.read_only =
            !request.writes && words.as_deref().is_some_and(|w| reads::one(w, &command));
        request.argv = words;
        detail.insert("command".into(), json!(command));
        detail.insert("words".into(), json!(rules::rule_words(&request)));
        if request.writes {
            detail.insert("writes".into(), json!(true));
        }
        if let Some(cwd) = cwd {
            detail.insert("cwd".into(), json!(cwd));
        }
        if let Some(r) = reason(input["description"].as_str()) {
            detail.insert("reason".into(), r);
        }
        ("command", title_command(&command, &notes))
    } else if EDIT_TOOLS.contains(&tool_name) {
        let mut files = Vec::new();
        if let Some((stat, diff, full)) = claude_edit(tool_name, input, tree, cwd) {
            if let Some(diff) = diff {
                detail.insert("diff".into(), json!(cap(diff)));
            }
            request.files.push(stat.path.clone());
            risk_files.push(full);
            files.push(stat);
        }
        detail.insert("files".into(), files_json(&files));
        ("edit", title_edit(&files))
    } else {
        detail.insert("input".into(), trimmed(input));
        ("tool", title_use(tool_name))
    };
    request.kind = kind.to_owned();
    Described {
        kind,
        tool_name: tool_name.to_owned(),
        title,
        detail: Value::Object(detail),
        request,
        call: None,
        risk_input: input.clone(),
        risk_cwd: cwd.map(str::to_owned),
        risk_files,
    }
}

// ---------------------------------------------------------------------------- Codex

/// The command actions that only read (section 8.4).
const READ_ACTIONS: &[&str] = &["read", "listFiles", "search"];

fn strings(value: &Value) -> Option<Vec<String>> {
    value.as_array().map(|l| {
        l.iter()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect()
    })
}

/// A Codex server request (section 8.3). `item` is the `fileChange` item that started before a
/// file change request, when the host saw it.
pub fn codex(
    root: &Path,
    method: &str,
    params: &Value,
    item: Option<&Value>,
    tree: &Path,
) -> Described {
    let mut detail = Map::new();
    let mut request = Request::default();
    let mut risk_files = Vec::new();
    let call = params["itemId"]
        .as_str()
        .or_else(|| params["callId"].as_str())
        .map(str::to_owned);
    if let Some(r) = reason(params["reason"].as_str()) {
        detail.insert("reason".into(), r);
    }
    let cwd = params["cwd"].as_str().map(str::to_owned);
    let (kind, tool_name, title, risk_input) = match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => {
            let argv = strings(&params["command"]);
            // The command is the authority for notes: an amendment or one action can omit
            // the rest of a compound command and must not make it a note-only request.
            let notes = match &argv {
                Some(argv)
                    if params["command"]
                        .as_array()
                        .is_some_and(|list| list.iter().all(Value::is_string)) =>
                {
                    rules::argv_notes(argv, root)
                }
                Some(_) => None,
                None => params["command"]
                    .as_str()
                    .and_then(|line| rules::command_notes(line, cfg!(windows), root)),
            }
            .unwrap_or_default();
            request.note_only = notes.len() == 1;
            // What a shell reads of it, for the rules. The words of an argv are one command, whatever they hold,
            // unless they are a shell wrapper's.
            let whole = match &argv {
                Some(argv) => rules::argv_script(argv).unwrap_or_default().to_owned(),
                None => rules::display_command(params["command"].as_str().unwrap_or("")),
            };
            let actions = params["commandActions"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let shown = crate::session::codex::command_of(params);
            request.writes = match &argv {
                Some(argv) => rules::argv_writes_file(argv),
                None => rules::writes_file(params["command"].as_str().unwrap_or("")),
            };
            let amendment = strings(&params["proposedExecpolicyAmendment"]).or(argv.clone());
            request.argv = rules::codex_words(amendment.as_deref(), &whole);
            // The actions are Codex's summary for a person and leave parts of the line out, so
            // the line itself has to say the same.
            request.read_only = !request.writes
                && !actions.is_empty()
                && actions.iter().all(|a| {
                    a["type"]
                        .as_str()
                        .is_some_and(|t| READ_ACTIONS.contains(&t))
                })
                && match &argv {
                    Some(argv) => reads::argv(argv),
                    None => params["command"].as_str().is_some_and(reads::line),
                };
            detail.insert("command".into(), json!(shown));
            request.tool_name = "command".to_owned();
            detail.insert("words".into(), json!(rules::rule_words(&request)));
            if request.writes {
                detail.insert("writes".into(), json!(true));
            }
            if let Some(cwd) = &cwd {
                detail.insert("cwd".into(), json!(cwd));
            }
            if !actions.is_empty() {
                detail.insert("actions".into(), Value::Array(actions));
            }
            let input = json!({ "command": shown, "cwd": cwd });
            (
                "command",
                "command".to_owned(),
                title_command(&shown, &notes),
                input,
            )
        }
        "item/fileChange/requestApproval" | "applyPatchApproval" => {
            let mut files = Vec::new();
            let mut diffs = Vec::new();
            let mut add = |path: &str, diff: Option<String>, new_lines: Option<usize>| {
                let full = absolute(tree, None, path).to_string_lossy().into_owned();
                let shown = relative(tree, &full);
                let (added, removed) = match (&diff, new_lines) {
                    (_, Some(n)) => (n, 0),
                    (Some(d), None) => hunk_counts(d),
                    (None, None) => (0, 0),
                };
                if let Some(d) = diff {
                    diffs.push((shown.clone(), d));
                }
                files.push(FileStat {
                    path: shown,
                    added,
                    removed,
                    new_file: new_lines.is_some(),
                });
                risk_files.push(full);
            };
            if let Some(changes) = item.and_then(|i| i["changes"].as_array()) {
                for change in changes {
                    let Some(path) = change["path"].as_str() else {
                        continue;
                    };
                    let diff = change["diff"].as_str().map(str::to_owned);
                    let added_file = change["kind"]["type"].as_str() == Some("add");
                    let new_lines =
                        added_file.then(|| diff.as_deref().map_or(0, |d| hunk_counts(d).0));
                    add(path, diff, new_lines);
                }
            } else if let Some(map) = params["fileChanges"].as_object() {
                // The legacy request names its changes itself.
                for (path, change) in map {
                    if let Some(content) = change["add"]["content"].as_str() {
                        add(path, None, Some(lines(content)));
                    } else if let Some(diff) = change["update"]["unified_diff"].as_str() {
                        add(path, Some(diff.to_owned()), None);
                    } else {
                        add(path, None, None);
                    }
                }
            }
            let diff = match &diffs[..] {
                [] => None,
                [(_, one)] => Some(one.clone()),
                many => Some(
                    many.iter()
                        .map(|(path, d)| {
                            let (from, to) = (named("a", path), named("b", path));
                            format!("--- {from}\n+++ {to}\n{d}")
                        })
                        .collect::<String>(),
                ),
            };
            if let Some(diff) = diff {
                detail.insert("diff".into(), json!(cap(diff)));
            }
            request.files = files.iter().map(|f| f.path.clone()).collect();
            detail.insert("files".into(), files_json(&files));
            let input = json!({ "changes": item.map_or(Value::Null, |i| i["changes"].clone()) });
            ("edit", "fileChange".to_owned(), title_edit(&files), input)
        }
        "mcpServer/elicitation/request" => {
            // Codex asks before a tool call of an MCP server other than LEMON's (section 7.3).
            let (server, tool) = crate::session::codex::tool_call(params).unwrap_or_default();
            let name = if server.is_empty() {
                tool
            } else {
                format!("{server}/{tool}")
            };
            let meta = params
                .get("_meta")
                .or_else(|| params.get("request").and_then(|r| r.get("_meta")));
            let arguments = meta
                .and_then(|m| m.get("tool_params"))
                .cloned()
                .unwrap_or(Value::Null);
            let arguments = match &arguments {
                Value::String(text) => serde_json::from_str(text).unwrap_or(arguments),
                _ => arguments,
            };
            detail.insert("input".into(), trimmed(&arguments));
            let title = title_use(&name);
            let input = json!({ "tool": name, "arguments": arguments });
            ("tool", name, title, input)
        }
        _ => {
            // `item/permissions/requestApproval`: extra permissions, such as network.
            let permissions = params.get("permissions").cloned().unwrap_or(Value::Null);
            let network = permissions
                .get("network")
                .is_some_and(|v| !v.is_null() && v != &json!(false));
            detail.insert("input".into(), trimmed(&permissions));
            let host = ["host", "hostname", "domain"]
                .iter()
                .find_map(|k| {
                    permissions["network"]
                        .get(*k)
                        .or_else(|| params.get(*k))
                        .and_then(Value::as_str)
                })
                .map(str::to_owned);
            if network {
                (
                    "network",
                    "permissions".to_owned(),
                    title_network(host.as_deref()),
                    params.clone(),
                )
            } else {
                (
                    "permissions",
                    "permissions".to_owned(),
                    crate::coded!(
                        "approval.title.permissions",
                        json!({}),
                        "Allow extra permissions"
                    ),
                    params.clone(),
                )
            }
        }
    };
    request.kind = kind.to_owned();
    request.tool_name.clone_from(&tool_name);
    Described {
        kind,
        tool_name,
        title,
        detail: Value::Object(detail),
        request,
        call,
        risk_input,
        risk_cwd: cwd,
        risk_files,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_claude_edit_gets_its_diff_from_the_file_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let tree = dir.path();
        std::fs::create_dir_all(tree.join("src")).unwrap();
        std::fs::write(tree.join("src/a.ts"), "one\ntwo\nthree\n").unwrap();
        let path = tree.join("src/a.ts").to_string_lossy().into_owned();
        let d = claude(
            Path::new("/lemon"),
            "Edit",
            &json!({"file_path": path, "old_string": "two\n", "new_string": "2\n2b\n"}),
            tree,
            None,
        );
        assert_eq!(d.kind, "edit");
        assert_eq!(d.title.text, "Edit src/a.ts (+2 \u{2212}1)");
        assert_eq!(
            d.detail["files"],
            json!([{"path": "src/a.ts", "added": 2, "removed": 1}])
        );
        let diff = d.detail["diff"].as_str().unwrap();
        assert!(
            diff.starts_with("--- a/src/a.ts\n+++ b/src/a.ts\n@@"),
            "{diff}"
        );
        assert!(diff.contains("-two\n+2\n+2b\n"), "{diff}");
        assert_eq!(d.request.files, vec!["src/a.ts"]);
        let new = claude(
            Path::new("/lemon"),
            "Write",
            &json!({"file_path": tree.join("src/new.ts").to_string_lossy(), "content": "a\nb\n"}),
            tree,
            None,
        );
        assert_eq!(new.title.text, "Write src/new.ts (new file, 2 lines)");
    }

    #[test]
    fn a_claude_command_and_another_tool() {
        let d = claude(
            Path::new("/lemon"),
            "Bash",
            &json!({"command": "npm install date-fns@4"}),
            Path::new("/w"),
            Some("/w"),
        );
        assert_eq!(d.kind, "command");
        assert_eq!(d.title.text, "Run npm install date-fns@4");
        assert_eq!(d.detail["command"], "npm install date-fns@4");
        assert!(d.detail.get("reason").is_none(), "{}", d.detail);
        assert_eq!(
            d.request.argv.as_deref().unwrap(),
            ["npm", "install", "date-fns@4"]
        );
        // What the agent says about its command is its reason, a claim, as Codex's is (section 8.1).
        let said = claude(
            Path::new("/lemon"),
            "Bash",
            &json!({"command": "npm install date-fns@4", "description": " Month boundaries are simpler with date-fns. "}),
            Path::new("/w"),
            Some("/w"),
        );
        assert_eq!(
            said.detail["reason"],
            json!({"text": "Month boundaries are simpler with date-fns.", "provenance": "claim"})
        );
        assert!(said.detail.get("input").is_none(), "{}", said.detail);
        let web = claude(
            Path::new("/lemon"),
            "WebFetch",
            &json!({"url": "https://example.invalid"}),
            Path::new("/w"),
            None,
        );
        assert_eq!(
            (web.kind, web.title.text.as_str()),
            ("tool", "Use WebFetch")
        );
    }

    #[test]
    fn a_codex_file_change_takes_the_item_diff() {
        let item = json!({"type": "fileChange", "id": "i1", "changes": [
            {"path": "/work/repo/README.md", "kind": {"type": "update", "move_path": null},
             "diff": "@@ -3 +3,2 @@\n line one\n+line two\n"}]});
        let d = codex(
            Path::new("/lemon"),
            "item/fileChange/requestApproval",
            &json!({"threadId": "t", "turnId": "u", "itemId": "i1", "reason": null}),
            Some(&item),
            Path::new("/work/repo"),
        );
        assert_eq!(d.detail["diff"], "@@ -3 +3,2 @@\n line one\n+line two\n");
        assert_eq!(
            d.detail["files"],
            json!([{"path": "README.md", "added": 1, "removed": 0}])
        );
        assert_eq!(d.title.text, "Edit README.md (+1 \u{2212}0)");
        assert_eq!(d.call.as_deref(), Some("i1"));
    }

    #[test]
    fn a_codex_command_shows_the_script_and_reads_its_actions() {
        let d = codex(
            Path::new("/lemon"),
            "item/commandExecution/requestApproval",
            &json!({"itemId": "x", "command": "/usr/bin/zsh -lc 'cat README.md'", "cwd": "/w",
                    "commandActions": [{"type": "read", "command": "cat README.md", "name": "README.md"}],
                    "proposedExecpolicyAmendment": ["cat", "README.md"], "reason": "to look"}),
            None,
            Path::new("/w"),
        );
        assert_eq!(d.title.text, "Run cat README.md");
        assert_eq!(d.detail["command"], "cat README.md");
        assert_eq!(
            d.detail["reason"],
            json!({"text": "to look", "provenance": "claim"})
        );
        assert!(d.request.read_only);
        let legacy = codex(
            Path::new("/lemon"),
            "execCommandApproval",
            &json!({"callId": "c", "command": ["/bin/sh", "-lc", "git push --force"], "cwd": "/w"}),
            None,
            Path::new("/w"),
        );
        assert_eq!(
            legacy.request.argv.as_deref().unwrap(),
            ["git", "push", "--force"]
        );
        assert!(!legacy.request.read_only);
    }

    #[test]
    fn a_chained_codex_command_is_asked_for_as_it_will_read() {
        let chain = "npm test && npm run lint";
        for line in [
            format!("/usr/bin/zsh -lc '{chain}'"),
            format!("'C:\\Windows\\powershell.exe' -Command '{chain}'"),
        ] {
            let d = codex(
                Path::new("/lemon"),
                "item/commandExecution/requestApproval",
                &json!({"itemId": "x", "command": line, "cwd": "/w", "commandActions": []}),
                None,
                Path::new("/w"),
            );
            assert_eq!(d.detail["command"], chain, "{line}");
            assert_eq!(d.title.text, format!("Run {chain}"));
        }
        // What a rule reads stays the line: a script of PowerShell is not split like one of sh.
        let d = codex(
            Path::new("/lemon"),
            "item/commandExecution/requestApproval",
            &json!({"itemId": "x", "command": r"'C:\Windows\powershell.exe' -Command 'git status \; rm a'",
                    "cwd": "/w", "commandActions": []}),
            None,
            Path::new("/w"),
        );
        assert_ne!(
            d.request
                .argv
                .as_deref()
                .and_then(|w| w.first())
                .map(String::as_str),
            Some("git")
        );
    }

    #[test]
    fn a_codex_network_permission() {
        let d = codex(
            Path::new("/lemon"),
            "item/permissions/requestApproval",
            &json!({"itemId": "p", "permissions": {"network": {"host": "registry.npmjs.org"}}}),
            None,
            Path::new("/w"),
        );
        assert_eq!(d.kind, "network");
        assert_eq!(d.title.text, "Allow network access to registry.npmjs.org");
    }
}
