//! The to-do list of an agent that reports no plan, drawn as one (docs/desktop.md section 8.7).
//! Nothing is stored: the list is the engine's own, and a reported plan takes over by being there.
use super::{
    model::{Feature, Origin, Plan, PlanState, Source, SourceKind, Step, StepState},
    percent,
    words::{self, NAME, TITLE},
};
use crate::{
    app::{
        model::call_id,
        state,
        store::{conversation_of, conversations, started},
    },
    steps::plan as items,
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension};

/// All items count the same.
const SIZE: u32 = 3;
const ID: &str = "todo-";

/// The newest to-do list of the conversations of the project: those that called LEMON and those that
/// were started in it. One that its agent emptied is none.
pub fn newest(db: &Connection, workspace: &str) -> Result<Option<Plan>> {
    let mut lists: Vec<((i64, i64), i64, String)> = Vec::new();
    for call in conversations(db, workspace)? {
        let Some(session) = session_of(db, (&call.agent, &call.conversation))? else {
            continue;
        };
        let list: Option<(i64, i64)> = db
            .prepare_cached(&format!(
                "SELECT at, id FROM steps WHERE session=?1 AND kind='plan' AND {}
                 ORDER BY at DESC, id DESC LIMIT 1",
                items::KEPT
            ))?
            .query_row([session], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        if let Some(told) = list {
            lists.push((told, session, call_id(&call.agent, &call.conversation)));
        }
    }
    lists.sort_by_key(|(told, ..)| std::cmp::Reverse(*told));
    for (_, session, conversation) in lists {
        let plan = of_session(db, workspace, session, &conversation)?;
        if plan.is_some() {
            return Ok(plan);
        }
    }
    Ok(None)
}

/// The session of a conversation (agent, ID). One that Codex has not named yet is known by the session
/// itself.
pub(super) fn session_of(db: &Connection, who: (&str, &str)) -> Result<Option<i64>> {
    let named = db
        .prepare_cached(
            "SELECT id FROM sessions WHERE actor=?1 AND agent_session=?2 ORDER BY id LIMIT 1",
        )?
        .query_row([who.0, who.1], |row| row.get(0))
        .optional()?;
    match named {
        Some(session) => Ok(Some(session)),
        None => started(db, who.0, who.1),
    }
}

/// The to-do list with this plan ID, as long as a conversation of the window has it.
pub fn by_id(db: &Connection, id: &str) -> Result<Option<Plan>> {
    let Some(session) = id.strip_prefix(ID).and_then(|n| n.parse::<i64>().ok()) else {
        return Ok(None);
    };
    match conversation_of(db, session)? {
        None => Ok(None),
        Some(of) => {
            let conversation = call_id(&of.agent, &of.conversation);
            of_session(db, &of.workspace, session, &conversation)
        }
    }
}

fn of_session(
    db: &Connection,
    workspace: &str,
    session: i64,
    conversation: &str,
) -> Result<Option<Plan>> {
    let items = items::compute(&items::kept(db, session)?);
    if items.is_empty() {
        return Ok(None);
    }
    let title = state::title_of(db, session)?;
    // The steps with items are what the list is computed from: a new list and a changed state both
    // come as one.
    let (created, updated, seq): (i64, i64, i64) = db
        .prepare_cached(&format!(
            "SELECT min(at), max(at), max(seq) FROM steps WHERE session=?1 AND {}",
            items::KEPT
        ))?
        .query_row([session], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
    let by = Source {
        kind: SourceKind::Inference,
        conversation: Some(conversation.to_owned()),
        at: updated,
    };
    let steps: Vec<Step> = (0..)
        .zip(&items)
        .map(|(order, item)| {
            let state = match item.status {
                "completed" => StepState::Done,
                // What an agent is stuck in has begun and is not finished.
                "in_progress" | "blocked" => StepState::Doing,
                _ => StepState::Todo,
            };
            Step {
                id: format!("item-{}", order + 1),
                feature: "f1".to_owned(),
                name: words::short(&item.text, NAME),
                size: SIZE,
                // A list has an order and says nothing of what waits for what.
                after: Vec::new(),
                state,
                now: None,
                share: None,
                tasks: Vec::new(),
                owners: match state {
                    StepState::Todo => Vec::new(),
                    _ => vec![conversation.to_owned()],
                },
                started: None,
                ended: None,
                order,
                by: by.clone(),
                reason: None,
                part: 0.0,
                minutes: None,
                undone: None,
            }
        })
        .collect();
    let open = steps.iter().any(|s| s.state != StepState::Done);
    let mut plan = Plan {
        id: format!("{ID}{session}"),
        workspace: workspace.to_owned(),
        number: 1,
        title: words::short(&title, TITLE),
        state: if open {
            PlanState::Active
        } else {
            PlanState::Done
        },
        from: Origin::Todo,
        features: vec![Feature {
            id: "f1".to_owned(),
            name: words::short(&title, NAME),
            after: Vec::new(),
            order: 0,
            percent: 0,
        }],
        percent: percent::of(&steps),
        steps,
        created,
        updated,
        seq,
    };
    percent::fill(&mut plan);
    Ok(Some(plan))
}
