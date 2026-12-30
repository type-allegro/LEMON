//! `Run its checks` and what the tests that failed said (docs/desktop.md sections 12.2 and 12.4).
//!
//! | Method          | Where                                                                    |
//! | --------------- | ------------------------------------------------------------------------ |
//! | `check.command` | `command`: the newest check of an agent with other test files in it      |
//! | `check.run`     | `run`: the one place where LEMON runs something of a project by itself   |
//! | `check.stop`    | `run`, as the end of the host and an emptied project do                  |
//! | `check.failed`  | `failed`, which reads the stored output with `output`                    |
//! | `app.checks`    | here: the command the person sets in the place of the one LEMON finds    |
mod command;
mod failed;
mod output;
mod run;

pub use run::{CheckEnd, Checks, OpenCheck, close, recover, stop_in};

use super::{App, model::CheckCommand, once, store};
use crate::{
    api::{ApiResult, ErrorKind, fail, refuse},
    approval::record::next_seq,
    coded,
    coderun::detect_verify,
    flow::{self, Flow},
    journal::{Shared, internal},
    rpc::call,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;

/// How long a check command may be, as of a Run (docs/extension.md section 14.4).
const LONGEST: usize = 2_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Asked {
    project: String,
    path: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    project: String,
    path: Option<String>,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stop {
    event: i64,
    change: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Failed {
    project: String,
    path: String,
}

#[derive(Serialize)]
struct Nothing {}

/// Runs a `check.*` method.
pub fn call_method(
    app: &App,
    journal: &Shared,
    method: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    match method {
        "check.command" => call(params, |p: Asked| {
            command::of(app, journal, &p.project, p.path.as_deref(), now)
        }),
        "check.run" => call(params, |p: Run| {
            run::start(
                app,
                journal,
                (&p.project, p.path.as_deref()),
                &p.change,
                params,
                now,
            )
        }),
        "check.stop" => call(params, |p: Stop| {
            run::stop(app, journal, p.event, &p.change, params, now)?;
            Ok(Nothing {})
        }),
        "check.failed" => call(params, |p: Failed| {
            failed::of(app, journal, &p.project, &p.path, now)
        }),
        _ => Err(fail(ErrorKind::Unsupported, "Unsupported command")),
    }
}

/// `app.checks`: the check command of a project. An empty one takes away what the person set.
pub fn set(
    journal: &Shared,
    (project, command): (&str, &str),
    change: &str,
    params: &Value,
    now: i64,
) -> ApiResult<Value> {
    let command = command.trim();
    if command.chars().count() > LONGEST || command.contains(['\n', '\r', '\0']) {
        return Err(refuse(
            ErrorKind::Invalid,
            coded!(
                "check.refused.command",
                json!({}),
                "Give the check command on one line, at most 2,000 characters."
            ),
        ));
    }
    let found = detect_verify(&folder(journal, project)?, None);
    let set = Some(command).filter(|command| !command.is_empty());
    once(journal, "app.checks", change, params, now, |j| {
        j.transact(|c| {
            let seq = next_seq(c)?;
            store::set_check_command(c, project, set, seq)
        })
        .map_err(internal)?;
        let set = set.map(str::to_owned);
        serde_json::to_value(CheckCommand { set, found }).map_err(internal)
    })
}

/// The folder of a project, which has to be there.
pub(super) fn folder(journal: &Shared, project: &str) -> ApiResult<PathBuf> {
    let found = journal.with(|j| {
        let mut read = j
            .db()
            .prepare_cached("SELECT root FROM workspaces WHERE id=?1")
            .map_err(internal)?;
        let mut rows = read.query([project]).map_err(internal)?;
        let row = rows.next().map_err(internal)?;
        row.map(|row| row.get::<_, String>(0))
            .transpose()
            .map_err(internal)
    })?;
    let root = PathBuf::from(found.ok_or_else(super::storage::unknown_project)?);
    if !root.is_dir() {
        return Err(refuse(
            ErrorKind::NotFound,
            coded!(
                "check.refused.noFolder",
                json!({}),
                "The folder of this project is not there."
            ),
        ));
    }
    Ok(root)
}

/// A path of a file as the map spells it.
fn valid(path: &str) -> ApiResult<()> {
    if flow::valid_path(path) {
        return Ok(());
    }
    Err(fail(ErrorKind::Invalid, "Give a path inside the project."))
}

/// The map of the host. An `App` without a host has one of its own.
fn map<'a>(app: &'a App, journal: &Shared) -> &'a Flow {
    app.flow.get_or_init(|| Flow::new(journal.root()))
}
