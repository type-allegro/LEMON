//! The plan of a project (docs/desktop.md chapter 8).
//!
//! What other modules call: `store::current` for the plan on the map, `store::step_of` for the step
//! a request belongs to. The agents' tools are `tell` (what they are told) and `set` and `report`.
mod edit;
pub mod far;
pub mod form;
mod input;
pub mod meanwhile;
mod model;
mod percent;
pub mod store;
pub mod tell;
mod todo;
pub mod undone;
mod words;

pub(crate) use input::OPS;
pub use tell::text;

pub use model::{
    Feature, Origin, Percent, Plan, PlanChange, PlanState, Reason, ReasonKind, Source, SourceKind,
    Step, StepState, Task, Was,
};

use crate::{
    api::{ApiError, ApiResult, ErrorKind, fail, refuse},
    app::model::call_id,
    coded,
    domain::{digest, valid_id},
    journal::{Shared, internal},
    rpc::{call, unsupported_method},
};
use edit::By;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

/// The one line of an uncalled conversation (section 8.6).
pub const NOT_CALLED: &str = "LEMON is not open for this conversation, so nothing was recorded.";

/// Changes that `plan.changes` returns at most.
const CHANGES: usize = 200;

/// A refusal found inside a transaction: it takes back everything the transaction wrote.
#[derive(Debug)]
pub(crate) struct Refused(ApiError);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0.message)
    }
}

impl std::error::Error for Refused {}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ShowParams {
    workspace: Option<String>,
    plan: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ListParams {
    workspace: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangesParams {
    plan: String,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetParams {
    agent: String,
    conversation: String,
    plan: Value,
    change: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReportParams {
    agent: String,
    conversation: String,
    changes: Value,
    change: String,
}

/// Runs a `plan.*` method.
pub fn call_method(journal: &Shared, method: &str, params: &Value, now: i64) -> ApiResult<Value> {
    match method {
        "plan.show" => call(params, |p: ShowParams| show(journal, &p)),
        "plan.list" => call(params, |p: ListParams| {
            journal.with(|j| {
                known_project(j.db(), &p.workspace)?;
                let plans = store::list(j.db(), &p.workspace).map_err(internal)?;
                Ok(json!({ "plans": plans }))
            })
        }),
        "plan.changes" => call(params, |p: ChangesParams| {
            let limit = p.limit.unwrap_or(CHANGES).min(CHANGES);
            journal.with(|j| {
                if store::by_id(j.db(), &p.plan).map_err(internal)?.is_none() {
                    return Err(no_plan());
                }
                let changes = store::changes(j.db(), &p.plan, limit).map_err(internal)?;
                Ok(json!({ "changes": changes }))
            })
        }),
        "plan.set" => call(params, |p: SetParams| {
            set(
                journal,
                Who::Here(&p.agent, &p.conversation),
                &p.plan,
                &p.change,
                now,
            )
            .map(|set| set.plan)
        }),
        "plan.report" => call(params, |p: ReportParams| {
            report(
                journal,
                Who::Here(&p.agent, &p.conversation),
                &p.changes,
                &p.change,
                now,
            )
            .map(|report| report.plan)
        }),
        _ => unsupported_method(method, params, &[]),
    }
}

fn no_plan() -> ApiError {
    refuse(
        ErrorKind::NotFound,
        coded!(
            "plan.refused.unknown",
            json!({}),
            "This plan does not exist."
        ),
    )
}

fn known_project(db: &Connection, workspace: &str) -> ApiResult<()> {
    let known: Option<i64> = db
        .query_row("SELECT 1 FROM workspaces WHERE id=?1", [workspace], |r| {
            r.get(0)
        })
        .optional()
        .map_err(internal)?;
    match known {
        Some(_) => Ok(()),
        None => Err(refuse(
            ErrorKind::NotFound,
            coded!(
                "plan.refused.project",
                json!({}),
                "LEMON does not know this project."
            ),
        )),
    }
}

fn show(journal: &Shared, p: &ShowParams) -> ApiResult<Option<Plan>> {
    journal.with(|j| match (&p.workspace, &p.plan) {
        (Some(workspace), None) => {
            known_project(j.db(), workspace)?;
            store::shown(j.db(), workspace).map_err(internal)
        }
        (None, Some(plan)) => match store::by_id(j.db(), plan).map_err(internal)? {
            Some(plan) => Ok(Some(plan)),
            None => Err(no_plan()),
        },
        _ => Err(fail(
            ErrorKind::Invalid,
            "Give the workspace or the plan, one of the two.",
        )),
    })
}

/// The plan as a write left it.
pub struct Written {
    pub plan: Plan,
    /// The percentage before.
    pub before: u32,
    /// The `seq` that this write left: a plan with another one changed since.
    pub seq: i64,
    /// The request that this write made about the plan.
    pub approval: Option<String>,
}

/// Who writes into a plan.
#[derive(Debug, Clone, Copy)]
pub enum Who<'a> {
    /// A conversation of this computer (agent, ID), in the plan of its project.
    Here(&'a str, &'a str),
    /// One of another computer, by the name the plan has for it, in the plan of a project here
    /// (docs/inside.md section 9.3).
    There { project: &'a str, name: &'a str },
}

impl<'a> From<(&'a str, &'a str)> for Who<'a> {
    fn from((agent, conversation): (&'a str, &'a str)) -> Self {
        Self::Here(agent, conversation)
    }
}

impl Who<'_> {
    /// The project, and the name of the conversation in its plan.
    pub(crate) fn place(self, journal: &Shared, now: i64) -> ApiResult<(String, String)> {
        match self {
            Self::Here(agent, conversation) => Ok((
                project_of(journal, (agent, conversation), now)?,
                call_id(agent, conversation),
            )),
            Self::There { project, name } => Ok((project.to_owned(), name.to_owned())),
        }
    }
}

/// Stores the plan that a conversation sent. `change` is the ID of this write: sent again it changes
/// nothing.
pub fn set<'a>(
    journal: &Shared,
    who: impl Into<Who<'a>>,
    plan: &Value,
    change: &str,
    now: i64,
) -> ApiResult<Written> {
    set_and_ask(journal, who, plan, change, now, |_, _| Ok(None))
}

/// The same with a request about the plan, which `ask` makes in the same transaction and names: no
/// other conversation can change the plan between the two (section 8.2). Sent again, the write names
/// the request it made.
pub fn set_and_ask<'a>(
    journal: &Shared,
    who: impl Into<Who<'a>>,
    plan: &Value,
    change: &str,
    now: i64,
    ask: impl FnOnce(&Connection, &Plan) -> anyhow::Result<Option<String>>,
) -> ApiResult<Written> {
    write(
        journal,
        who.into(),
        ("plan.set", plan, change),
        now,
        |db, workspace, by| {
            let given = input::plan(plan).map_err(wrong)?;
            let plan = store::set(db, workspace, &given, by)?;
            Ok(Written {
                before: 0,
                seq: plan.seq,
                approval: ask(db, &plan)?,
                plan,
            })
        },
    )
}

/// Applies the changes that a conversation reported, all of them or none.
pub fn report<'a>(
    journal: &Shared,
    who: impl Into<Who<'a>>,
    changes: &Value,
    change: &str,
    now: i64,
) -> ApiResult<Written> {
    write(
        journal,
        who.into(),
        ("plan.report", changes, change),
        now,
        |db, workspace, by| {
            let changes = input::changes(changes).map_err(wrong)?;
            let (plan, before) = store::report(db, workspace, &changes, by)?;
            Ok(Written {
                before,
                seq: plan.seq,
                approval: None,
                plan,
            })
        },
    )
}

/// The project of a called conversation, or of one that was started in the app. Any other
/// conversation reports nothing.
pub fn project_of(
    journal: &Shared,
    (agent, conversation): (&str, &str),
    now: i64,
) -> ApiResult<String> {
    if let Some(called) = crate::app::known(journal, agent, conversation, now)? {
        return Ok(called.workspace);
    }
    // An agent of work that was started in the app has the tools too (section 8.5).
    let started = journal.with(|j| {
        let session = crate::app::store::started(j.db(), agent, conversation).map_err(internal)?;
        match session {
            Some(session) => crate::app::store::conversation_of(j.db(), session).map_err(internal),
            None => Ok(None),
        }
    })?;
    match started {
        Some(of) => Ok(of.workspace),
        None => Err(fail(ErrorKind::NotFound, NOT_CALLED)),
    }
}

fn wrong(said: String) -> anyhow::Error {
    anyhow::Error::new(Refused(fail(ErrorKind::Invalid, said)))
}

/// One write of a conversation in one transaction, so that two conversations are taken one after
/// the other. What is kept of it is the ID of the plan and not the plan: sent again, it answers
/// with the plan as it is then.
fn write(
    journal: &Shared,
    who: Who<'_>,
    (method, sent, change): (&str, &Value, &str),
    now: i64,
    body: impl FnOnce(&Connection, &str, &By<'_>) -> anyhow::Result<Written>,
) -> ApiResult<Written> {
    if !valid_id(change) {
        return Err(fail(ErrorKind::Invalid, "The change ID is not valid."));
    }
    let (workspace, conversation) = who.place(journal, now)?;
    let fingerprint = digest(json!([conversation, sent]).to_string().as_bytes());
    journal.with(|j| {
        j.transact(|db| {
            if let Some(before) = stored(db, change, method, &fingerprint)? {
                return Ok(before);
            }
            let by = By {
                conversation: &conversation,
                at: now,
            };
            let written = body(db, &workspace, &by)?;
            let kept = json!({ "plan": written.plan.id, "before": written.before,
                "seq": written.seq, "approval": written.approval });
            db.prepare_cached(
                "INSERT INTO commands(change, method, digest, result, at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?
            .execute(params![change, method, fingerprint, kept.to_string(), now])?;
            Ok(written)
        })
        .map_err(|error| match error.downcast::<Refused>() {
            Ok(Refused(refusal)) => refusal,
            Err(error) => internal(error),
        })
    })
}

/// What a write with this change ID left, when it was sent before.
fn stored(
    db: &Connection,
    change: &str,
    method: &str,
    fingerprint: &str,
) -> anyhow::Result<Option<Written>> {
    let row: Option<(String, String, String)> = db
        .prepare_cached("SELECT method, digest, result FROM commands WHERE change=?1")?
        .query_row([change], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    let Some((m, d, result)) = row else {
        return Ok(None);
    };
    if m != method || d != fingerprint {
        return Err(anyhow::Error::new(Refused(fail(
            ErrorKind::Conflict,
            "The change ID was used with different content.",
        ))));
    }
    let kept: Value = serde_json::from_str(&result)?;
    let plan = store::by_id(db, kept["plan"].as_str().unwrap_or(""))?;
    Ok(plan.map(|plan| Written {
        before: kept["before"].as_u64().unwrap_or(0) as u32,
        seq: kept["seq"].as_i64().unwrap_or(plan.seq),
        approval: kept["approval"].as_str().map(str::to_owned),
        plan,
    }))
}
