//! The Changes of a scope (docs/extension.md section 13.1): `changes.list` and `changes.file`.
//!
//! A change is an `edit` event with the versions it stored. This module reads them for an
//! episode, a session, a Run, a time window, some paths, a map node or a task, and shows each file
//! with who changed it, in which step, for which instruction, how sure LEMON is (section 18) and
//! whether it was checked since. Revert (`crate::revert`) reads the same facts, and so does
//! `app.changes`, which tells a day by its tasks (`sets`) and what no commit holds (`uncommitted`).
pub mod data;
pub(crate) mod detail;
mod net;
pub(crate) mod sets;
pub(crate) mod uncommitted;
mod view;
#[cfg(test)]
pub(crate) mod work;

pub use view::{
    ChangeEdit, ChangeFile, ChangeFileText, ChangeGroup, ChangeList, Filters, PassedCheck, Totals,
    confidence_level,
};
pub(crate) use view::{edits_by, is_by};

use crate::{api::ApiResult, journal::Shared, rpc::call};
use data::Scope;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    workspace: String,
    scope: Value,
    who: Option<String>,
    checks: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    workspace: String,
    scope: Value,
    who: Option<String>,
    path: String,
}

/// Answers one method of this module (docs/extension.md section 22.1).
pub fn call_method(journal: &Shared, method: &str, params: &Value, now: i64) -> ApiResult<Value> {
    match method {
        "changes.list" => call(params, |p: List| {
            let scope = Scope::parse(&p.scope)?;
            let filters = Filters::parse(p.who, p.checks)?;
            journal.with(|j| j.change_list(&p.workspace, &scope, &filters, now))
        }),
        "changes.file" => call(params, |p: File| {
            let scope = Scope::parse(&p.scope)?;
            let filters = Filters::parse(p.who, None)?;
            if p.path.is_empty() || p.path.len() > 1000 {
                return Err(crate::api::fail(
                    crate::api::ErrorKind::Invalid,
                    "The path is not valid.",
                ));
            }
            let (mut file, source) = journal.with(|j| {
                let file = j.change_file(&p.workspace, &scope, &filters, &p.path)?;
                Ok((file, j.run_source(&p.workspace, &scope)?))
            })?;
            if let Some((root, files)) = source {
                file.read_run(&root, &files);
            }
            Ok(file)
        }),
        _ => Err(crate::api::fail(
            crate::api::ErrorKind::Unsupported,
            "Unsupported command",
        )),
    }
}
