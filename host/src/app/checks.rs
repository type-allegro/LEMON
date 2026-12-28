//! `Run its checks` and what the tests that failed said (docs/desktop.md sections 12.2 and 12.4).
//!
//! | Method          | Where                                                                    |
//! | --------------- | ------------------------------------------------------------------------ |
//! | `check.command` | `command`: the newest check of an agent with other test files in it      |
//! | `check.run`     | `run`: the one place where LEMON runs something of a project by itself   |
//! | `check.stop`    | `run`, as the end of the host and an emptied project do                  |
//! | `check.failed`  | `failed`, which reads the stored output with `output`                    |
mod command;
mod failed;
mod output;
mod run;

pub use run::{CheckEnd, Checks, OpenCheck, close, recover, stop_in};

use super::App;
use crate::{
    api::{ApiResult, ErrorKind, fail},
    flow::{self, Flow},
    journal::{Shared, internal},
    rpc::call,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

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

/// The folder of a project, which has to be there.
fn folder(journal: &Shared, project: &str) -> ApiResult<PathBuf> {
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
        return Err(crate::api::refuse(
            ErrorKind::NotFound,
            crate::coded!(
                "check.refused.noFolder",
                serde_json::json!({}),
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
