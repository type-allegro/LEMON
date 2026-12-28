//! What the newest check says of the tests that failed and lead to a file (docs/desktop.md sections 12.4
//! and 14.8), read from its stored output.
use super::{App, command, folder, map, output, valid};
use crate::{
    api::ApiResult,
    flow::{
        self,
        files::{ancestors, is_test},
    },
    journal::{CheckResult, Shared, check_result_of, internal},
};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::{Value, json};
use std::{collections::BTreeSet, fs, path::Path};

#[derive(Debug, Serialize)]
pub struct Answer {
    event: i64,
    at: i64,
    tests: Vec<Test>,
}

#[derive(Debug, Serialize)]
struct Test {
    path: String,
    title: Option<String>,
    lines: Vec<String>,
}

/// `check.failed`: `None` when no test that reaches the file failed in the newest check that counts for
/// it on the map.
pub fn of(
    app: &App,
    journal: &Shared,
    project: &str,
    path: &str,
    now: i64,
) -> ApiResult<Option<Answer>> {
    let root = folder(journal, project)?;
    valid(path)?;
    let reach = command::reaching(app, journal, project, path, now)?;
    let mut reach: BTreeSet<String> = reach.into_iter().collect();
    if is_test(path) {
        reach.insert(path.to_owned());
    }
    let Some(event) = newest(app, journal, (project, path), &reach, now)? else {
        return Ok(None);
    };
    let found: Option<(i64, String)> = journal.with(|j| {
        let mut read = j
            .db()
            .prepare_cached("SELECT at, detail FROM events WHERE id=?1")
            .map_err(internal)?;
        read.query_row([event], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()
            .map_err(internal)
    })?;
    let Some((at, detail)) = found else {
        return Ok(None);
    };
    let detail: Value = serde_json::from_str(&detail).map_err(internal)?;
    if check_result_of(&detail) != CheckResult::Failed {
        return Ok(None);
    }
    let text = |name: &str| detail[name].as_str().unwrap_or("");
    let mut roots = vec![root.to_string_lossy().into_owned()];
    roots.extend(fs::canonicalize(&root).map(|r| r.to_string_lossy().into_owned()));
    let output = output::plain(text("output"), &roots);
    let tests = tests(&output, text("command"), path, &reach, &root);
    Ok((!tests.is_empty()).then_some(Answer { event, at, tests }))
}

/// The event of the newest check that counts for a file (section 12.3), as the map decides it: that
/// needs a file somebody edited, or one the output names. For any other the tests that lead to it say
/// it, with the newest check in which one of them failed.
fn newest(
    app: &App,
    journal: &Shared,
    (project, path): (&str, &str),
    reach: &BTreeSet<String>,
    now: i64,
) -> ApiResult<Option<i64>> {
    let flow = map(app, journal);
    let asked = json!({ "workspace": project, "node": format!("f:{path}") });
    let node = match flow::call_method(flow, journal, "flow.node", &asked, now) {
        Ok(node) => node,
        Err(error) if command::is_unknown(&error) => return Ok(None),
        Err(error) => return Err(error),
    };
    let mut overlays = node["overlays"].as_array().into_iter().flatten();
    if let Some(check) = overlays.find(|overlay| overlay["kind"] == "check") {
        // It names its check by the conversation and the time.
        return journal.with(|j| {
            let mut read = j
                .db()
                .prepare_cached(
                    "SELECT id FROM events
                     WHERE session=?1 AND at=?2 AND kind='command' AND json_extract(detail, '$.check')
                     ORDER BY id DESC LIMIT 1",
                )
                .map_err(internal)?;
            let of = [check["session"].as_i64(), check["at"].as_i64()];
            read.query_row(of, |row| row.get(0))
                .optional()
                .map_err(internal)
        });
    }
    let asked = json!({ "workspace": project, "level": "module" });
    let graph = flow::call_method(flow, journal, "flow.graph", &asked, now)?;
    let boxes = graph["checks"]["tests"].as_array().into_iter().flatten();
    let files = boxes.flat_map(|tests| tests["files"].as_array().into_iter().flatten());
    let failed = files.filter(|file| {
        file["result"] == "failed" && file["path"].as_str().is_some_and(|p| reach.contains(p))
    });
    let checks = failed.filter_map(|file| Some((file["began"].as_i64()?, file["check"].as_i64()?)));
    Ok(checks.max().map(|(_, check)| check))
}

/// The tests among `reach` that failed, and those that stand in the file itself, as the output says it.
fn tests(
    text: &str,
    command: &str,
    path: &str,
    reach: &BTreeSet<String>,
    root: &Path,
) -> Vec<Test> {
    let failures = output::failures(text);
    let known = !failures.is_empty();
    // A module of Rust can hold its own tests.
    let mut own = reach.clone();
    own.insert(path.to_owned());
    let found: Vec<Test> = failures
        .into_iter()
        .filter_map(|failure| {
            Some(Test {
                path: place(&failure.files, &own, root)?,
                title: failure.title,
                lines: failure.lines,
            })
        })
        .collect();
    if !found.is_empty() {
        return found;
    }
    // A runner that is not known, or an output whose start is gone: the files it names.
    let says = |line: &&str| {
        let line = line.to_lowercase();
        ["fail", "error", "not ok", "✖", "✗", "×"]
            .iter()
            .any(|word| line.contains(word))
    };
    let blamed: Vec<&str> = text.lines().filter(says).collect();
    let named = |text: &str| -> Vec<&String> { reach.iter().filter(|p| names(text, p)).collect() };
    let mut files = named(&blamed.join("\n"));
    if files.is_empty() && !known {
        files = named(text);
    }
    if files.is_empty() && !known {
        files = named(command);
    }
    let lines = output::last(text);
    let test = |path: &String| Test {
        path: path.clone(),
        title: None,
        lines: lines.clone(),
    };
    files.into_iter().map(test).collect()
}

/// The first of the places a test can stand at that is there; `None` when that file is not in `reach`.
fn place(files: &[String], reach: &BTreeSet<String>, root: &Path) -> Option<String> {
    let folders: BTreeSet<&str> = reach.iter().flat_map(|path| ancestors(path)).collect();
    for file in files {
        let file = file.replace('\\', "/");
        let (file, only_there) = match file.strip_prefix("./") {
            Some(file) => (file, true),
            None => (file.as_str(), false),
        };
        if reach.contains(file) {
            return Some(file.to_owned());
        }
        if root.join(file).is_file() {
            return None;
        }
        if only_there {
            continue;
        }
        // The program ran in a folder below the project's.
        let below = |path: &&String| {
            path.strip_suffix(file)
                .is_some_and(|folder| folder.ends_with('/'))
        };
        if let Some(path) = reach.iter().find(below) {
            return Some(path.clone());
        }
        if folders
            .iter()
            .any(|folder| root.join(folder).join(file).is_file())
        {
            return None;
        }
    }
    None
}

/// Whether a text names a file by its path, from any folder above it, as a word of its own.
fn names(text: &str, path: &str) -> bool {
    let of_name = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '.');
    let stands = |name: &str| {
        text.match_indices(name).any(|(at, _)| {
            let before = text[..at].strip_suffix("./").unwrap_or(&text[..at]);
            let after = &text[at + name.len()..];
            !before.ends_with(|c: char| of_name(c) || c == '/') && !after.starts_with(of_name)
        })
    };
    let mut name = path;
    loop {
        if stands(name) {
            return true;
        }
        match name.split_once('/') {
            Some((_, rest)) => name = rest,
            None => return false,
        }
    }
}
