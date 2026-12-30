//! The rows of the plans (docs/desktop.md section 9.2).
use super::{
    edit::{self, By},
    input::{Change, Given, cut},
    model::{
        Feature, Origin, Percent, Plan, PlanChange, PlanState, Source, SourceKind, Step, StepState,
        Task,
    },
    percent, todo,
};
use crate::{
    api::{ErrorKind, fail},
    approval::asks,
    steps::store::next_seq,
};
use anyhow::{Result, anyhow};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// `seq` is the journal's, so `journal.wait` wakes the window for these rows too. Lists and nested
/// values are JSON text; `place` is the order in the plan.
pub(crate) const TABLES: &str = "
CREATE TABLE IF NOT EXISTS plans(
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL,
  state TEXT NOT NULL, origin TEXT NOT NULL, conversation TEXT, reason TEXT, was TEXT,
  created INTEGER NOT NULL, updated INTEGER NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS plans_workspace ON plans(workspace, number);
CREATE INDEX IF NOT EXISTS plans_seq ON plans(seq);
CREATE TABLE IF NOT EXISTS plan_features(
  plan TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, after TEXT NOT NULL,
  place INTEGER NOT NULL, PRIMARY KEY(plan, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS plan_steps(
  plan TEXT NOT NULL, id TEXT NOT NULL, feature TEXT NOT NULL, name TEXT NOT NULL,
  size INTEGER NOT NULL, after TEXT NOT NULL, state TEXT NOT NULL, now TEXT, share REAL,
  owners TEXT NOT NULL, started INTEGER, ended INTEGER, place INTEGER NOT NULL,
  source TEXT NOT NULL, reason TEXT, minutes REAL, undone INTEGER,
  PRIMARY KEY(plan, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS plan_tasks(
  plan TEXT NOT NULL, step TEXT NOT NULL, place INTEGER NOT NULL, name TEXT NOT NULL,
  done INTEGER NOT NULL, PRIMARY KEY(plan, step, place)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS plan_changes(
  id INTEGER PRIMARY KEY AUTOINCREMENT, plan TEXT NOT NULL, at INTEGER NOT NULL,
  conversation TEXT, op TEXT NOT NULL, step TEXT, reason TEXT, before INTEGER NOT NULL,
  after INTEGER NOT NULL, task TEXT);
CREATE INDEX IF NOT EXISTS plan_changes_plan ON plan_changes(plan, id);
";

/// A plan with the conversation that made it.
struct Stored {
    plan: Plan,
    conversation: Option<String>,
}

/// A word of an enum as its column holds it: the one of the wire.
fn word(value: impl Serialize) -> Result<String> {
    match serde_json::to_value(value)? {
        Value::String(word) => Ok(word),
        other => Err(anyhow!("{other} is no word")),
    }
}

fn of_word<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> Result<T> {
    Ok(serde_json::from_value(Value::String(row.get(column)?))?)
}

fn of_json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> Result<T> {
    Ok(serde_json::from_str(row.get_ref(column)?.as_str()?)?)
}

fn maybe_json<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> Result<Option<T>> {
    match row.get_ref(column)?.as_str_or_null()? {
        None => Ok(None),
        Some(text) => Ok(serde_json::from_str(text)?),
    }
}

fn load(db: &Connection, id: &str) -> Result<Option<Stored>> {
    let mut stmt = db.prepare_cached(
        "SELECT workspace, number, title, state, origin, conversation, was, created, updated, seq
         FROM plans WHERE id=?1",
    )?;
    let mut rows = stmt.query([id])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let mut plan = Plan {
        id: id.to_owned(),
        workspace: row.get(0)?,
        number: row.get(1)?,
        title: row.get(2)?,
        state: of_word(row, 3)?,
        from: of_word(row, 4)?,
        features: features(db, id)?,
        steps: steps(db, id)?,
        percent: Percent {
            was: maybe_json(row, 6)?,
            ..percent::of(&[])
        },
        created: row.get(7)?,
        updated: row.get(8)?,
        seq: row.get(9)?,
    };
    percent::fill(&mut plan);
    Ok(Some(Stored {
        plan,
        conversation: row.get(5)?,
    }))
}

fn features(db: &Connection, plan: &str) -> Result<Vec<Feature>> {
    let mut stmt = db.prepare_cached(
        "SELECT id, name, after, place FROM plan_features WHERE plan=?1 ORDER BY place",
    )?;
    let mut rows = stmt.query([plan])?;
    let mut features = Vec::new();
    while let Some(row) = rows.next()? {
        features.push(Feature {
            id: row.get(0)?,
            name: row.get(1)?,
            after: of_json(row, 2)?,
            order: row.get(3)?,
            percent: 0,
        });
    }
    Ok(features)
}

fn steps(db: &Connection, plan: &str) -> Result<Vec<Step>> {
    let mut tasks: HashMap<String, Vec<Task>> = HashMap::new();
    let mut stmt = db.prepare_cached(
        "SELECT step, name, done FROM plan_tasks WHERE plan=?1 ORDER BY step, place",
    )?;
    let mut rows = stmt.query([plan])?;
    while let Some(row) = rows.next()? {
        tasks.entry(row.get(0)?).or_default().push(Task {
            name: row.get(1)?,
            done: row.get(2)?,
        });
    }
    let mut stmt = db.prepare_cached(
        "SELECT id, feature, name, size, after, state, now, share, owners, started, ended, place,
           source, reason, minutes, undone FROM plan_steps WHERE plan=?1 ORDER BY place",
    )?;
    let mut rows = stmt.query([plan])?;
    let mut steps = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        steps.push(Step {
            feature: row.get(1)?,
            name: row.get(2)?,
            size: row.get(3)?,
            after: of_json(row, 4)?,
            state: of_word(row, 5)?,
            now: row.get(6)?,
            share: row.get(7)?,
            tasks: tasks.remove(&id).unwrap_or_default(),
            owners: of_json(row, 8)?,
            started: row.get(9)?,
            ended: row.get(10)?,
            order: row.get(11)?,
            by: of_json(row, 12)?,
            reason: maybe_json(row, 13)?,
            part: 0.0,
            minutes: row.get(14)?,
            undone: row.get(15)?,
            id,
        });
    }
    Ok(steps)
}

/// Fills in what follows from the steps and their places.
fn number(plan: &mut Plan) {
    percent::fill(plan);
    for (order, feature) in (0..).zip(&mut plan.features) {
        feature.order = order;
    }
    for (order, step) in (0..).zip(&mut plan.steps) {
        step.order = order;
    }
}

fn state_of(given: &Given) -> PlanState {
    if given.ask {
        PlanState::Proposed
    } else {
        PlanState::Active
    }
}

/// Stores `plan` with the next `seq`: its row, and of the rest what differs from `old`. A report
/// on a plan of 400 steps writes the steps it names and no others.
fn save(db: &Connection, old: Option<&Plan>, plan: &mut Plan, by: Option<&str>) -> Result<()> {
    number(plan);
    plan.seq = next_seq(db)?;
    let was = plan
        .percent
        .was
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    db.prepare_cached(
        "INSERT INTO plans(id, workspace, number, title, state, origin, conversation, was, created,
           updated, seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, state=excluded.state,
           conversation=coalesce(excluded.conversation, conversation), was=excluded.was,
           updated=excluded.updated, seq=excluded.seq",
    )?
    .execute(params![
        plan.id,
        plan.workspace,
        plan.number,
        plan.title,
        word(plan.state)?,
        word(plan.from)?,
        by,
        was,
        plan.created,
        plan.updated,
        plan.seq
    ])?;
    save_features(db, old.map_or(&[], |old| &old.features), plan)?;
    save_steps(db, old.map_or(&[], |old| &old.steps), plan)
}

/// Stores what an agent changed in the plan `old`. The request of a proposed plan asks about the plan
/// as it is, so it ends in the same transaction (section 8.2).
fn change(db: &Connection, old: &Plan, plan: &mut Plan, by: Option<&str>) -> Result<()> {
    save(db, Some(old), plan, by)?;
    if old.state == PlanState::Proposed {
        asks::plan_moved(db, &plan.id, plan.updated)?;
    }
    Ok(())
}

fn save_features(db: &Connection, old: &[Feature], plan: &Plan) -> Result<()> {
    let row = |f: &Feature| (f.name.clone(), f.after.clone(), f.order);
    for gone in old {
        if !plan.features.iter().any(|f| f.id == gone.id) {
            db.prepare_cached("DELETE FROM plan_features WHERE plan=?1 AND id=?2")?
                .execute([&plan.id, &gone.id])?;
        }
    }
    for feature in &plan.features {
        let same = old.iter().find(|f| f.id == feature.id);
        if same.is_none_or(|old| row(old) != row(feature)) {
            db.prepare_cached(
                "INSERT OR REPLACE INTO plan_features(plan, id, name, after, place)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?
            .execute(params![
                plan.id,
                feature.id,
                feature.name,
                serde_json::to_string(&feature.after)?,
                feature.order
            ])?;
        }
    }
    Ok(())
}

fn save_steps(db: &Connection, old: &[Step], plan: &Plan) -> Result<()> {
    let known: HashMap<&str, &Step> = old.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut gone = known.clone();
    for step in &plan.steps {
        gone.remove(step.id.as_str());
        let old = known.get(step.id.as_str());
        if old.is_some_and(|old| *old == step) {
            continue;
        }
        db.prepare_cached(
            "INSERT OR REPLACE INTO plan_steps(plan, id, feature, name, size, after, state, now,
               share, owners, started, ended, place, source, reason, minutes, undone)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        )?
        .execute(params![
            plan.id,
            step.id,
            step.feature,
            step.name,
            step.size,
            serde_json::to_string(&step.after)?,
            word(step.state)?,
            step.now,
            step.share,
            serde_json::to_string(&step.owners)?,
            step.started,
            step.ended,
            step.order,
            serde_json::to_string(&step.by)?,
            step.reason
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            step.minutes,
            step.undone
        ])?;
        if old.map_or(&[][..], |old| &old.tasks) != step.tasks {
            forget_tasks(db, &plan.id, &step.id)?;
            for (place, task) in step.tasks.iter().enumerate() {
                db.prepare_cached(
                    "INSERT INTO plan_tasks(plan, step, place, name, done)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )?
                .execute(params![
                    plan.id,
                    step.id,
                    place as i64,
                    task.name,
                    task.done
                ])?;
            }
        }
    }
    for id in gone.keys() {
        forget_tasks(db, &plan.id, id)?;
        db.prepare_cached("DELETE FROM plan_steps WHERE plan=?1 AND id=?2")?
            .execute([&plan.id, *id])?;
    }
    Ok(())
}

fn forget_tasks(db: &Connection, plan: &str, step: &str) -> Result<()> {
    db.prepare_cached("DELETE FROM plan_tasks WHERE plan=?1 AND step=?2")?
        .execute([plan, step])?;
    Ok(())
}

/// The ID of the reported plan of the project that is proposed or active, else of its newest one, and
/// whether it counts. The newest one is replaced only when it gave way to the plan of another computer
/// (docs/inside.md section 9.3).
fn newest(db: &Connection, workspace: &str) -> Result<Option<(String, bool)>> {
    Ok(db
        .prepare_cached(
            "SELECT id, state<>'replaced' FROM plans WHERE workspace=?1
             ORDER BY state IN ('proposed', 'active') DESC, number DESC LIMIT 1",
        )?
        .query_row([workspace], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?)
}

/// Whether the project has a reported plan of its own that counts.
pub fn has_own(db: &Connection, workspace: &str) -> Result<bool> {
    Ok(newest(db, workspace)?.is_some_and(|(_, counts)| counts))
}

/// The reported plan of the project that is proposed or active, else its newest one, when it counts.
fn reported(db: &Connection, workspace: &str) -> Result<Option<Stored>> {
    match newest(db, workspace)? {
        Some((id, true)) => load(db, &id),
        _ => Ok(None),
    }
}

/// The plan of the project that is proposed or active, else its newest one, else the newest to-do
/// list of its called conversations (section 8.7). `None` when its plan gave way to the one of another
/// computer.
pub fn current(db: &Connection, workspace: &str) -> Result<Option<Plan>> {
    match newest(db, workspace)? {
        Some((id, true)) => Ok(load(db, &id)?.map(|stored| stored.plan)),
        Some(_) => Ok(None),
        None => todo::newest(db, workspace),
    }
}

/// The same to read, also a plan that gave way.
pub fn shown(db: &Connection, workspace: &str) -> Result<Option<Plan>> {
    match newest(db, workspace)? {
        Some((id, _)) => Ok(load(db, &id)?.map(|stored| stored.plan)),
        None => todo::newest(db, workspace),
    }
}

/// The projects with a reported plan that counts and their folders: first those whose plan is proposed
/// or active, of these the one that changed last.
pub fn with_plans(db: &Connection) -> Result<Vec<(String, String)>> {
    let projects = db
        .prepare_cached(
            "SELECT w.id, w.root FROM workspaces w JOIN plans p ON p.id=(
               SELECT id FROM plans WHERE workspace=w.id
               ORDER BY state IN ('proposed', 'active') DESC, number DESC LIMIT 1)
             WHERE p.state<>'replaced'
             ORDER BY p.state IN ('proposed', 'active') DESC, p.updated DESC, w.id",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(projects)
}

/// The plan of the project gives way at `at` to the one of another computer: it is kept as one that
/// another plan took the place of (section 8.2).
pub fn give_way(db: &Connection, workspace: &str, at: i64) -> Result<()> {
    match reported(db, workspace)? {
        Some(stored) => replaced(db, stored.plan, at),
        None => Ok(()),
    }
}

fn replaced(db: &Connection, old: Plan, at: i64) -> Result<()> {
    let mut plan = old.clone();
    plan.state = PlanState::Replaced;
    plan.updated = at;
    change(db, &old, &mut plan, None)
}

/// Any plan by its ID, also one that was replaced.
pub fn by_id(db: &Connection, id: &str) -> Result<Option<Plan>> {
    match load(db, id)? {
        Some(stored) => Ok(Some(stored.plan)),
        None => todo::by_id(db, id),
    }
}

/// The reported plans of the project, the newest first.
pub fn list(db: &Connection, workspace: &str) -> Result<Vec<Plan>> {
    let ids = db
        .prepare_cached("SELECT id FROM plans WHERE workspace=?1 ORDER BY number DESC")?
        .query_map([workspace], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut plans = Vec::new();
    for id in ids {
        plans.extend(load(db, &id)?.map(|stored| stored.plan));
    }
    Ok(plans)
}

/// The changes of a plan, the newest first.
pub fn changes(db: &Connection, plan: &str, limit: usize) -> Result<Vec<PlanChange>> {
    let rows = db
        .prepare_cached(
            "SELECT id, at, conversation, op, step, reason, before, after FROM plan_changes
             WHERE plan=?1 ORDER BY id DESC LIMIT ?2",
        )?
        .query_map(params![plan, limit as i64], |row| {
            Ok(PlanChange {
                id: row.get(0)?,
                plan: plan.to_owned(),
                at: row.get(1)?,
                conversation: row.get(2)?,
                op: row.get(3)?,
                step: row.get(4)?,
                reason: row.get(5)?,
                before: row.get(6)?,
                after: row.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

/// The task of a step that a change finished, by its name in the plan: an agent may write it in
/// other letters (section 8.2).
fn finished(step: &str, before: &[Step], after: &[Step]) -> Option<String> {
    let tasks = |steps: &[Step]| {
        let of = steps.iter().find(|one| one.id == step);
        of.map(|one| one.tasks.clone()).unwrap_or_default()
    };
    let open = tasks(before).into_iter().filter(|task| !task.done);
    let open: Vec<String> = open.map(|task| task.name).collect();
    let done = tasks(after).into_iter().filter(|task| task.done);
    done.map(|task| task.name).find(|name| open.contains(name))
}

/// What a change did, as its row keeps it: the `op`, the step, the reason and the finished task.
struct What<'a> {
    op: &'a str,
    step: Option<&'a str>,
    reason: Option<&'a str>,
    task: Option<&'a str>,
}

/// Keeps a change with the percentage before and after it. One of the person has no conversation.
fn keep(
    db: &Connection,
    plan: &str,
    (conversation, at): (Option<&str>, i64),
    what: &What<'_>,
    (before, after): (u32, u32),
) -> Result<()> {
    db.prepare_cached(
        "INSERT INTO plan_changes(plan, at, conversation, op, step, reason, before, after, task)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )?
    .execute(params![
        plan,
        at,
        conversation,
        what.op,
        what.step,
        what.reason,
        before,
        after,
        what.task
    ])?;
    Ok(())
}

/// Stores the plan a conversation sent (section 8.2). It takes the place of a proposed plan, and of
/// one of the same conversation in which nothing has begun; any other plan in progress stays unless
/// `replace` gives the reason for a new one.
pub fn set(db: &Connection, workspace: &str, given: &Given, by: &By<'_>) -> Result<Plan> {
    let mut open = reported(db, workspace)?
        .filter(|s| matches!(s.plan.state, PlanState::Proposed | PlanState::Active));
    if let Some(stored) = &mut open {
        let mine = stored.conversation.as_deref() == Some(by.conversation);
        let begun = stored.plan.steps.iter().any(|s| !s.owners.is_empty());
        let gives_way = stored.plan.state == PlanState::Proposed || (mine && !begun);
        if given.replace.is_none() && !gives_way {
            return Err(refused(ErrorKind::Conflict, in_the_way(&stored.plan)));
        }
    }
    // An agent that got no answer sends its plan once more: that is no other plan. It waited, so
    // nothing was reported on it since.
    if let Some(stored) = &open
        && stored.conversation.as_deref() == Some(by.conversation)
        && reason_of(db, &stored.plan.id)? == given.replace
        && says_the_same(&stored.plan, given, by)
    {
        return Ok(stored.plan.clone());
    }
    let mut old = None;
    let (id, number, created) = match open {
        Some(stored) if given.replace.is_none() => {
            let place = (
                stored.plan.id.clone(),
                stored.plan.number,
                stored.plan.created,
            );
            old = Some(stored.plan);
            place
        }
        open => {
            if let Some(stored) = open {
                replaced(db, stored.plan, by.at)?;
            }
            let last: Option<u32> = db
                .prepare_cached("SELECT max(number) FROM plans WHERE workspace=?1")?
                .query_row([workspace], |row| row.get(0))?;
            let id = &uuid::Uuid::new_v4().simple().to_string()[..16];
            (format!("p-{id}"), last.unwrap_or(0) + 1, by.at)
        }
    };
    let known = old.as_ref().map_or(&[][..], |old| &old.features);
    let (features, steps) =
        edit::made(given, known, by).map_err(|said| refused(ErrorKind::Invalid, said))?;
    let mut plan = Plan {
        id,
        workspace: workspace.to_owned(),
        number,
        title: given.title.clone(),
        state: state_of(given),
        from: Origin::Reported,
        percent: percent::of(&steps),
        features,
        steps,
        created,
        updated: by.at,
        seq: 0,
    };
    edit::settle(&mut plan);
    match &old {
        Some(old) => change(db, old, &mut plan, Some(by.conversation))?,
        None => save(db, None, &mut plan, Some(by.conversation))?,
    }
    let before = old.map_or(0, |old| old.percent.value);
    let why = given.replace.as_deref();
    keep(
        db,
        &plan.id,
        (Some(by.conversation), by.at),
        &What {
            op: "set",
            step: None,
            reason: why,
            task: None,
        },
        (before, plan.percent.value),
    )?;
    if let Some(why) = why {
        db.prepare_cached("UPDATE plans SET reason=?2 WHERE id=?1")?
            .execute([&plan.id, why])?;
    }
    Ok(plan)
}

/// A refusal inside a transaction, which takes back what it wrote.
fn refused(kind: ErrorKind, said: impl AsRef<str>) -> anyhow::Error {
    anyhow::Error::new(super::Refused(fail(kind, said)))
}

fn in_the_way(plan: &Plan) -> String {
    if percent::is_empty(plan) {
        return format!(
            "The project has a plan already: \"{}\", and it has no step left. Put new steps in with \
             report_progress and add, or send replace with the reason when the person asked for a \
             new plan.",
            cut(&plan.title)
        );
    }
    let done = plan
        .steps
        .iter()
        .filter(|s| s.state == StepState::Done)
        .count();
    let count = plan
        .steps
        .iter()
        .filter(|s| s.state != StepState::Dropped)
        .count();
    format!(
        "The project has a plan already: \"{}\", {}%, {done} of {count} steps done. Join it with \
         report_progress (get_plan lists its steps, add puts in new ones), or send replace with the \
         reason when the person asked for a new plan.",
        cut(&plan.title),
        plan.percent.value
    )
}

/// Why a plan took the place of another one, as its agent said.
fn reason_of(db: &Connection, id: &str) -> Result<Option<String>> {
    Ok(db
        .prepare_cached("SELECT reason FROM plans WHERE id=?1")?
        .query_row([id], |row| row.get(0))?)
}

/// Whether `given` makes the plan that is there already.
fn says_the_same(plan: &Plan, given: &Given, by: &By<'_>) -> bool {
    let Ok((features, steps)) = edit::made(given, &plan.features, by) else {
        return false;
    };
    let mut made = Plan {
        title: given.title.clone(),
        state: state_of(given),
        percent: percent::of(&steps),
        features,
        steps,
        ..plan.clone()
    };
    edit::settle(&mut made);
    number(&mut made);
    made.title == plan.title
        && made.state == plan.state
        && made.features == plan.features
        && is_same(&plan.steps, &made.steps)
}

/// Whether the steps say the same, whoever said it last.
fn is_same(before: &[Step], after: &[Step]) -> bool {
    let same = |(was, is): (&Step, &Step)| {
        let mut was = was.clone();
        was.by.clone_from(&is.by);
        was == *is
    };
    before.len() == after.len() && before.iter().zip(after).all(same)
}

/// Applies the changes of a report one after the other, all of them or none (section 8.2). Returns
/// the plan and the percentage before.
pub fn report(
    db: &Connection,
    workspace: &str,
    changes: &[Change],
    by: &By<'_>,
) -> Result<(Plan, u32)> {
    let Some(Stored { plan: old, .. }) = reported(db, workspace)? else {
        return Err(refused(
            ErrorKind::NotFound,
            "The project has no plan yet. Make one with set_plan, with the steps you have finished \
             as done.",
        ));
    };
    let mut plan = old.clone();
    let mut kept = Vec::new();
    for (i, change) in changes.iter().enumerate() {
        let (before, state) = (plan.steps.clone(), plan.state);
        let moved = edit::apply(&mut plan, i + 1, change, by)
            .map_err(|said| refused(ErrorKind::Invalid, said))?;
        // An agent that got no answer reports once more: that is no other change.
        if plan.state != state || !is_same(&before, &plan.steps) {
            let task =
                finished(&change.step, &before, &plan.steps).filter(|_| change.op() == "task_done");
            kept.push((change, moved, task));
        }
    }
    // Nothing of it is new: the plan is as it was, and a request that asks about it stays.
    if kept.is_empty() {
        let percent = old.percent.value;
        return Ok((old, percent));
    }
    // What the value was in the middle of a report was never on screen: the report as a whole makes
    // it fall, and the change that took the most says why.
    let (most, _) = kept.iter().fold(
        (None, 0),
        |(most, fall), (change, (from, to), _)| match from.saturating_sub(*to) {
            more if more > fall => (Some(change), more),
            _ => (most, fall),
        },
    );
    plan.percent.was = percent::was(
        plan.percent.was.take(),
        old.percent.value,
        plan.percent.value,
        most.and_then(|change| change.reason()).unwrap_or(""),
        by.at,
    );
    plan.updated = by.at;
    change(db, &old, &mut plan, None)?;
    for (given, moved, task) in kept {
        let what = What {
            op: given.op(),
            step: Some(&given.step),
            reason: given.reason(),
            task: task.as_deref(),
        };
        keep(db, &plan.id, (Some(by.conversation), by.at), &what, moved)?;
    }
    Ok((plan, old.percent.value))
}

/// What an undo of the person did to the plan: the steps it set back and the percentage before and
/// after, as the answer of `revert.apply` says it.
#[derive(Debug, Serialize)]
pub struct SetBack {
    id: String,
    steps: Vec<String>,
    before: u32,
    after: u32,
}

/// Sets the finished steps that `which` finds in the reported plan back to do again, for an undo at
/// `at` (section 8.3). Each is a change of its own, and the undo as a whole makes the percentage fall.
/// `None` when there is no such step. The request of a proposed plan stays: an undo stops nobody.
pub fn set_back(
    db: &Connection,
    workspace: &str,
    at: i64,
    which: impl FnOnce(&Plan) -> Result<HashSet<String>>,
) -> Result<Option<SetBack>> {
    let Some(Stored { plan: old, .. }) = reported(db, workspace)? else {
        return Ok(None);
    };
    let is_done = |step: &Step| step.state == StepState::Done;
    if !old.steps.iter().any(is_done) {
        return Ok(None);
    }
    let names = which(&old)?;
    let mut plan = old.clone();
    let (mut steps, mut kept) = (Vec::new(), Vec::new());
    let mut value = old.percent.value;
    for i in 0..plan.steps.len() {
        if !is_done(&plan.steps[i]) || !names.contains(&plan.steps[i].id) {
            continue;
        }
        again(&mut plan.steps[i], at);
        let before = std::mem::replace(&mut value, percent::of(&plan.steps).value);
        steps.push(plan.steps[i].id.clone());
        kept.push((before, value));
    }
    if steps.is_empty() {
        return Ok(None);
    }
    let before = old.percent.value;
    plan.percent.was = percent::was(plan.percent.was.take(), before, value, "", at);
    plan.updated = at;
    edit::settle(&mut plan);
    save(db, Some(&old), &mut plan, None)?;
    for (step, moved) in steps.iter().zip(kept) {
        let what = What {
            op: "undo",
            step: Some(step),
            reason: None,
            task: None,
        };
        keep(db, &plan.id, (None, at), &what, moved)?;
    }
    Ok(Some(SetBack {
        id: plan.id,
        steps,
        before,
        after: value,
    }))
}

/// A finished step whose work the person took back at `at`. Who worked on it stays, for they are told
/// of it (section 8.5).
fn again(step: &mut Step, at: i64) {
    step.state = StepState::Todo;
    step.undone = Some(at);
    step.started = None;
    step.ended = None;
    step.now = None;
    step.share = None;
    for task in &mut step.tasks {
        task.done = false;
    }
    step.by = Source {
        kind: SourceKind::Person,
        conversation: None,
        at,
    };
}

/// What the conversation `was` (`<agent>/<conversation>`) reported is what `is` reported: its agent
/// named it only after its first report (section 8.5). Both names can be there already: a step keeps
/// one owner then. A plan with a row that changes gets the next `seq`, so that the window reads it
/// again. Returns whether there was one.
pub fn rename(db: &Connection, workspace: &str, was: &str, is: &str) -> Result<bool> {
    let plans = db
        .prepare_cached(
            "SELECT p.id FROM plans p WHERE p.workspace=?1 AND (p.conversation=?2
               OR EXISTS(SELECT 1 FROM plan_changes c WHERE c.plan=p.id AND c.conversation=?2)
               OR EXISTS(SELECT 1 FROM plan_steps s WHERE s.plan=p.id
                 AND (instr(s.owners, ?3) OR instr(s.source, ?3) OR instr(s.reason, ?3))))
             ORDER BY p.number",
        )?
        .query_map(
            params![workspace, was, serde_json::to_string(was)?],
            |row| row.get::<_, String>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in &plans {
        let Some(Stored { plan: old, .. }) = load(db, id)? else {
            continue;
        };
        db.prepare_cached(
            "UPDATE plan_changes SET conversation=?3 WHERE plan=?1 AND conversation=?2",
        )?
        .execute([id.as_str(), was, is])?;
        db.prepare_cached("UPDATE plans SET conversation=?3 WHERE id=?1 AND conversation=?2")?
            .execute([id.as_str(), was, is])?;
        let mut plan = old.clone();
        for step in &mut plan.steps {
            if step.owners.iter().any(|owner| owner == was) {
                let known = step.owners.iter().any(|owner| owner == is);
                step.owners.retain(|owner| !known || owner != was);
                for owner in step.owners.iter_mut().filter(|owner| *owner == was) {
                    is.clone_into(owner);
                }
            }
            if step.by.conversation.as_deref() == Some(was) {
                step.by.conversation = Some(is.to_owned());
            }
            if let Some(reason) = step.reason.as_mut().filter(|r| r.conversation == was) {
                is.clone_into(&mut reason.conversation);
            }
        }
        save(db, Some(&old), &mut plan, None)?;
    }
    Ok(!plans.is_empty())
}

/// The step a conversation (`<agent>/<conversation>`) works on in the plan of its project: of its
/// own that are in progress, the one it began or touched last.
pub fn step_of(db: &Connection, workspace: &str, conversation: &str) -> Result<Option<String>> {
    let plan = match newest(db, workspace)? {
        Some((plan, true)) => plan,
        Some(_) => return Ok(None),
        None => {
            let list = todo::newest(db, workspace)?;
            return Ok(list.and_then(|plan| {
                let mut mine = plan.steps.into_iter().filter(|s| {
                    s.state == StepState::Doing
                        && s.owners.iter().any(|owner| owner == conversation)
                });
                mine.next().map(|step| step.id)
            }));
        }
    };
    // A step that came in progress with the plan has no change of its own: it counts as the oldest.
    Ok(db
        .prepare_cached(
            "SELECT s.id FROM plan_steps s
             WHERE s.plan=?1 AND s.state='doing'
               AND EXISTS(SELECT 1 FROM json_each(s.owners) WHERE value=?2)
             ORDER BY (SELECT max(c.id) FROM plan_changes c
                       WHERE c.plan=s.plan AND c.step=s.id AND c.conversation=?2) DESC NULLS LAST,
               s.place DESC LIMIT 1",
        )?
        .query_row([&plan, conversation], |row| row.get(0))
        .optional()?)
}

/// The person answered the request of a proposed plan: it starts, or it stays proposed until the
/// agent sends it changed (section 7.5). One whose steps are all finished is done with its start.
pub fn answered(db: &Connection, plan: &str, started: bool, at: i64) -> Result<()> {
    let proposed = load(db, plan)?.filter(|s| started && s.plan.state == PlanState::Proposed);
    let Some(Stored { plan: old, .. }) = proposed else {
        return Ok(());
    };
    let mut plan = old.clone();
    plan.state = PlanState::Active;
    plan.updated = at;
    edit::settle(&mut plan);
    save(db, Some(&old), &mut plan, None)
}
