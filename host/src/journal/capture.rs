//! Which files `lemonade-host record` captures for a payload (docs/extension.md sections 5.1, 5.5
//! and 5.6), so that versions are exact: the named file as it is on disk at hook time.
use super::{
    claude::EDIT_TOOLS as CLAUDE_EDIT_TOOLS,
    codex::PATCH_TOOL,
    cursor::{EDIT_TOOLS as CURSOR_EDIT_TOOLS, named_path},
    record::capture,
    spool::SpoolFile,
};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// The most files of one patch that are captured.
pub const MAX_PATCH_FILES: usize = 50;

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

fn full(folder: &str, named: &str) -> PathBuf {
    let path = Path::new(named);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        Path::new(folder).join(path)
    }
}

/// The paths a patch names: every `*** Add File: `, `*** Update File: `, `*** Delete File: `
/// and `*** Move to: ` line, once each, in order, at most [`MAX_PATCH_FILES`].
pub fn patch_paths(patch: &str) -> Vec<String> {
    const MARKS: [&str; 4] = [
        "*** Add File: ",
        "*** Update File: ",
        "*** Delete File: ",
        "*** Move to: ",
    ];
    let mut found: Vec<String> = Vec::new();
    for line in patch.lines() {
        let Some(rest) = MARKS.iter().find_map(|m| line.strip_prefix(m)) else {
            continue;
        };
        let path = rest.trim();
        if path.is_empty() || found.iter().any(|f| f == path) {
            continue;
        }
        found.push(path.to_owned());
        if found.len() == MAX_PATCH_FILES {
            break;
        }
    }
    found
}

/// Whether `patch` updates the file `path`: it was there then. A name in the patch belongs to
/// `folder` unless it is absolute.
pub(super) fn updates(patch: &str, folder: &str, path: &str) -> bool {
    patch
        .lines()
        .filter_map(|line| line.strip_prefix("*** Update File: "))
        .any(|named| super::paths::clean(full(folder, named.trim())) == Path::new(path))
}

/// Whose payload a hook of `--source source` got. Cursor runs the Claude Code hooks beside its own
/// (section 4.2): a payload that names `cursor_version` there is Cursor's.
pub(super) fn payload_source<'a>(source: &'a str, payload: &Value) -> &'a str {
    if source == "claude-code" && payload.get("cursor_version").is_some() {
        "cursor"
    } else {
        source
    }
}

/// Cursor names its workspace in `workspace_roots`: where a payload has no `cwd`, the first
/// absolute one is the working folder (section 4.6).
pub fn workspace_root(source: &str, payload: &Value) -> Option<String> {
    if payload_source(source, payload) != "cursor" {
        return None;
    }
    payload
        .get("workspace_roots")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .find(|r| Path::new(r).is_absolute())
        .map(str::to_owned)
}

/// The files of one hook call. `folder` is the working folder that relative paths belong to.
pub fn files(source: &str, payload: &Value, folder: &str) -> Vec<SpoolFile> {
    let hook = text(payload, "hook_event_name");
    let tool = text(payload, "tool_name");
    let input = payload.get("tool_input");
    let named: Vec<String> = match payload_source(source, payload) {
        "claude-code" => {
            let tool_hook = hook == "PreToolUse"
                || hook == "PostToolUse"
                || (hook.is_empty() && !tool.is_empty());
            if !(tool_hook && CLAUDE_EDIT_TOOLS.contains(&tool)) {
                return Vec::new();
            }
            ["file_path", "notebook_path", "path"]
                .iter()
                .find_map(|k| input?.get(*k)?.as_str())
                .filter(|n| !n.is_empty())
                .map(str::to_owned)
                .into_iter()
                .collect()
        }
        "codex" => {
            let tool_hook = hook == "PreToolUse"
                || hook == "PostToolUse"
                || (hook.is_empty() && !tool.is_empty());
            if !(tool_hook && tool == PATCH_TOOL) {
                return Vec::new();
            }
            let patch = input.map_or("", |i| text(i, "command"));
            patch_paths(patch)
        }
        "cursor" => {
            // The Claude Code hooks have no `afterFileEdit`: there the tool's own report has the
            // file after the edit.
            let edit = match hook {
                "preToolUse" | "PreToolUse" => CURSOR_EDIT_TOOLS.contains(&tool),
                "postToolUse" | "PostToolUse" => {
                    source == "claude-code" && CURSOR_EDIT_TOOLS.contains(&tool)
                }
                "afterFileEdit" => true,
                _ => false,
            };
            if !edit {
                return Vec::new();
            }
            let file = if hook == "afterFileEdit" {
                Some(text(payload, "file_path")).filter(|f| !f.is_empty())
            } else {
                input.and_then(named_path)
            };
            file.map(str::to_owned).into_iter().collect()
        }
        _ => Vec::new(),
    };
    named.iter().map(|n| capture(&full(folder, n))).collect()
}
