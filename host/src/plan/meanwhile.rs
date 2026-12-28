//! What an agent is told that happened while none of its calls waited (docs/desktop.md section 8.5):
//! the person's answer to a plan that no call got, and the undos of its changes (`undone`). It is told
//! once, behind everything else the next call of a plan tool says, and the call that was told it gets
//! the same when it is sent once more.
use super::{model::PlanState, store, tell, undone::Work};
use crate::{
    api::ApiResult,
    approval::asks::{self, Late},
    journal::{Shared, internal},
};
use rusqlite::{Connection, OptionalExtension, params};

/// The call of a plan tool that is answered now.
#[derive(Debug, Clone, Copy)]
pub struct Told<'a> {
    /// Its ID, the same when it is sent once more.
    pub change: &'a str,
    /// The request it waits for: it hears that answer from `approval.wait`.
    pub approval: Option<&'a str>,
    /// Whether it sent the plan and stored it.
    pub sets: bool,
}

/// The sentences for a call of the conversation `who` (agent, ID), `None` when nothing happened since
/// it was told the last time.
pub fn told(
    shared: &Shared,
    who: (&str, &str),
    call: Told<'_>,
    now: i64,
) -> ApiResult<Option<String>> {
    shared.with(|j| {
        let c = j.db();
        let Some(work) = Work::of(c, who).map_err(internal)? else {
            return Ok(None);
        };
        if let Some(said) = said(c, work.session, call.change).map_err(internal)? {
            return Ok(said);
        }
        let mut late = asks::not_handed_over(c, work.session).map_err(internal)?;
        late.retain(|late| Some(late.id.as_str()) != call.approval);
        let known = known(c, work.session).map_err(internal)?;
        let undo = work.newest_undo(c).map_err(internal)?;
        // Most questions about the plan end here. A write keeps that it was told nothing: what happens
        // from now on is told by the next call, and not by this one when it is sent once more.
        let is_news = !late.is_empty() || undo > known;
        if !is_news && !is_kept(c, call.change).map_err(internal)? {
            return Ok(None);
        }
        let mut ends = Vec::new();
        for late in &late {
            ends.extend(answer(c, late, call.sets).map_err(internal)?);
        }
        if undo > known {
            ends.extend(work.undone(c, known, now)?);
        }
        let said = (!ends.is_empty()).then(|| ends.join(" "));
        // An older LEMON reads here up to which request an agent knows the answers.
        let asked = late.iter().map(|late| late.n).max().unwrap_or(0);
        j.transact(|c| {
            for late in &late {
                asks::handed_over(c, &late.id)?;
            }
            c.execute(
                "INSERT INTO app_told(session, change, upto, asked, said)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![work.session, call.change, undo.max(known), asked, said],
            )?;
            Ok(())
        })
        .map_err(internal)?;
        Ok(said)
    })
}

/// What the call `change` was told already.
fn said(c: &Connection, session: i64, change: &str) -> rusqlite::Result<Option<Option<String>>> {
    c.prepare_cached("SELECT said FROM app_told WHERE session=?1 AND change=?2")?
        .query_row(params![session, change], |row| row.get(0))
        .optional()
}

/// Whether the call `change` stored something.
fn is_kept(c: &Connection, change: &str) -> rusqlite::Result<bool> {
    c.prepare_cached("SELECT 1 FROM commands WHERE change=?1")?
        .exists([change])
}

/// The number of the undo up to which the agent knows what was taken back.
fn known(c: &Connection, session: i64) -> rusqlite::Result<i64> {
    c.prepare_cached("SELECT coalesce(max(upto), 0) FROM app_told WHERE session=?1")?
        .query_row([session], |row| row.get(0))
}

/// What is true of a late answer now, for a call that `sets` the plan or not. The words of the person
/// are told with what they were about; a start is told only while the plan is the one that was started.
fn answer(c: &Connection, late: &Late, sets: bool) -> anyhow::Result<Option<String>> {
    let Some(plan) = store::by_id(c, &late.plan)? else {
        return Ok(None);
    };
    let is_current =
        store::current(c, &plan.workspace)?.is_some_and(|current| current.id == plan.id);
    if late.started {
        // The start was the last write of the plan, or this call sent another one.
        let is_as_started = !sets || plan.updated == late.at;
        let goes_on = is_current && plan.state != PlanState::Proposed && is_as_started;
        return Ok(goes_on.then(|| tell::STARTED.to_owned()));
    }
    let words = &late.words;
    Ok(Some(if !is_current {
        format!(
            "The person asked for changes to the earlier plan \"{}\" in the LEMON window: \"{words}\"",
            plan.title
        )
    } else if plan.seq > late.seq {
        format!(
            "The person asked for changes in the LEMON window before the plan changed: \"{words}\""
        )
    } else if late.again || sets {
        format!(
            "The person asked for changes in the LEMON window before you asked again: \"{words}\""
        )
    } else {
        tell::send_again(&late.message)
    }))
}
