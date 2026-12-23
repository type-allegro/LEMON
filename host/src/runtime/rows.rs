//! Stored rows of the run ledger, the settle rule and the read models built from them.
use super::*;
use crate::domain::{Blueprint, History, Observation, Packet, Proposal, Provider, valid_id};
use crate::store::{Damage, is_damage};
use rusqlite::{Connection, OptionalExtension, params};
use serde::de::DeserializeOwned;
use serde_json::Value;

pub(super) type R<T> = Result<T, Refusal>;

/// One English sentence without a file system path.
pub(super) fn refuse(kind: RefusalKind, message: impl AsRef<str>) -> Refusal {
    let text = message.as_ref().trim();
    let message = if text.ends_with(['.', '!', '?']) {
        text.to_owned()
    } else {
        format!("{text}.")
    };
    Refusal { kind, message }
}

pub(super) fn invalid(message: impl AsRef<str>) -> Refusal {
    refuse(RefusalKind::Invalid, message)
}

pub(super) fn not_found(message: impl AsRef<str>) -> Refusal {
    refuse(RefusalKind::NotFound, message)
}

pub(super) fn stale(message: impl AsRef<str>) -> Refusal {
    refuse(RefusalKind::Stale, message)
}

pub(super) fn conflict(message: impl AsRef<str>) -> Refusal {
    refuse(RefusalKind::Conflict, message)
}

/// Storage and encoding failures can mention the data folder, so none of
/// their text is passed on.
pub(super) fn internal<E>(_: E) -> Refusal {
    refuse(
        RefusalKind::Internal,
        "The host could not complete the request",
    )
}

pub(super) fn damaged<E>(_: E) -> Refusal {
    refuse(
        RefusalKind::Damaged,
        "The stored project file failed validation and was left unchanged",
    )
}

/// A stored row, column or JSON text that does not hold. The row is kept as it
/// is. The sentence names no file and no row.
pub(super) fn stored_damage<E>(_: E) -> Refusal {
    refuse(
        RefusalKind::Damaged,
        "Stored data failed validation and was left unchanged",
    )
}

impl From<rusqlite::Error> for Refusal {
    fn from(error: rusqlite::Error) -> Self {
        use rusqlite::Error as E;
        // What a row holds that cannot be read as its column says is damage.
        // Anything else is the database itself failing.
        match error {
            E::FromSqlConversionFailure(..)
            | E::IntegralValueOutOfRange(..)
            | E::InvalidColumnType(..)
            | E::Utf8Error(..) => stored_damage(error),
            _ => internal(error),
        }
    }
}

impl From<serde_json::Error> for Refusal {
    fn from(error: serde_json::Error) -> Self {
        internal(error)
    }
}

impl From<anyhow::Error> for Refusal {
    fn from(error: anyhow::Error) -> Self {
        if is_damage(&error) {
            stored_damage(error)
        } else {
            internal(error)
        }
    }
}

pub(super) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

pub(super) fn sql(v: u64) -> i64 {
    i64::try_from(v).unwrap_or(i64::MAX)
}

pub(super) fn unsql(v: i64) -> u64 {
    u64::try_from(v).unwrap_or(0)
}

/// The wire name of a unit-only enum.
pub(super) fn name<T: Serialize>(value: &T) -> String {
    match serde_json::to_value(value) {
        Ok(Value::String(text)) => text,
        _ => String::new(),
    }
}

pub(super) fn from_name<T: DeserializeOwned>(text: &str) -> R<T> {
    serde_json::from_value(Value::String(text.to_owned())).map_err(stored_damage)
}

pub(super) fn json<T: Serialize>(value: &T) -> R<String> {
    Ok(serde_json::to_string(value)?)
}

/// Decodes a stored text. A text that does not decode is damage.
pub(super) fn unjson<T: DeserializeOwned>(text: &str) -> R<T> {
    serde_json::from_str(text).map_err(stored_damage)
}

fn opt_json<T: DeserializeOwned>(text: Option<String>) -> R<Option<T>> {
    text.as_deref().map(unjson).transpose()
}

pub(super) fn is_final(state: RunState) -> bool {
    matches!(
        state,
        RunState::Approved | RunState::Rejected | RunState::Cancelled | RunState::Superseded
    )
}

pub(super) fn role_title(role: TaskRole) -> &'static str {
    match role {
        TaskRole::Implementation => "Implementation",
        TaskRole::Regression => "Regression",
        TaskRole::Verification => "Verification",
    }
}

pub(super) const WORKERS: [TaskRole; 2] = [TaskRole::Implementation, TaskRole::Regression];

#[derive(Debug, Clone)]
pub(super) struct RunRow {
    pub id: String,
    pub project: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub base_revision: u64,
    pub base_fingerprint: String,
    pub base: Blueprint,
    pub proposal: Proposal,
    pub spec: RunSpec,
    pub writes: Writes,
    pub state: RunState,
    pub hold: bool,
    pub interrupted: bool,
    pub cancel: Option<Cancel>,
    pub rejection: Option<Rejection>,
    pub disposition: Option<RunState>,
    pub rechecks: Option<String>,
    pub superseded_by: Option<String>,
    pub last_seq: u64,
}

#[derive(Debug, Clone)]
pub(super) struct TaskRow {
    pub role: TaskRole,
    pub state: TaskState,
    pub assignment: Option<Assignment>,
    pub attempt: Option<String>,
    pub attempts: u32,
}

#[derive(Debug, Clone)]
pub(super) struct AttemptRow {
    pub id: String,
    pub run_id: String,
    pub role: TaskRole,
    pub number: u32,
    pub provider: Option<Provider>,
    pub model: Option<String>,
    pub state: AttemptState,
    pub packet_sha256: Option<String>,
    pub queued_at: u64,
    pub started_at: Option<u64>,
    pub ended_at: Option<u64>,
    pub pid: Option<u32>,
    pub exit_code: Option<i32>,
    pub failure: Option<Failure>,
    /// Not yet inserted.
    pub fresh: bool,
}

/// Everything about one run that the settle rule and the views need.
#[derive(Debug, Clone)]
pub(super) struct Agg {
    pub run: RunRow,
    pub tasks: Vec<TaskRow>,
    pub attempts: Vec<AttemptRow>,
    /// The latest join, accepted or refused.
    pub join: Option<Join>,
    pub approval_pending: bool,
    /// The run row is not inserted yet.
    pub fresh: bool,
    /// Events and packets that the next flush writes.
    pub events: Vec<EventBody>,
    pub packets: Vec<(String, Packet)>,
}

impl Agg {
    pub fn task(&self, role: TaskRole) -> &TaskRow {
        self.tasks
            .iter()
            .find(|t| t.role == role)
            .expect("every run has three tasks")
    }

    pub fn task_mut(&mut self, role: TaskRole) -> &mut TaskRow {
        self.tasks
            .iter_mut()
            .find(|t| t.role == role)
            .expect("every run has three tasks")
    }

    pub fn attempt(&self, id: &str) -> Option<&AttemptRow> {
        self.attempts.iter().find(|a| a.id == id)
    }

    pub fn attempt_mut(&mut self, id: &str) -> Option<&mut AttemptRow> {
        self.attempts.iter_mut().find(|a| a.id == id)
    }

    pub fn current(&self, role: TaskRole) -> Option<&AttemptRow> {
        self.task(role)
            .attempt
            .as_deref()
            .and_then(|id| self.attempt(id))
    }

    /// An attempt is running or stopping.
    pub fn busy(&self) -> bool {
        self.attempts
            .iter()
            .any(|a| matches!(a.state, AttemptState::Running | AttemptState::Stopping))
    }

    pub fn push(&mut self, event: EventBody) {
        self.events.push(event);
    }

    /// The latest join, when it was refused and refers to both current worker attempts.
    pub fn refused_join(&self) -> Option<&Join> {
        let join = self.join.as_ref().filter(|j| !j.accepted)?;
        let current = |role| self.task(role).attempt.as_deref();
        (current(TaskRole::Implementation) == Some(join.implementation.as_str())
            && current(TaskRole::Regression) == Some(join.regression.as_str()))
        .then_some(join)
    }

    /// The accepted join for the current pair of worker attempts.
    pub fn accepted_join(&self) -> Option<&Join> {
        let join = self.join.as_ref().filter(|j| j.accepted)?;
        let current = |role| self.task(role).attempt.as_deref();
        (current(TaskRole::Implementation) == Some(join.implementation.as_str())
            && current(TaskRole::Regression) == Some(join.regression.as_str()))
        .then_some(join)
    }

    /// Settles the run state (docs/runtime.md, "Run state"). The first matching rule wins.
    pub fn settle(&mut self, now: u64, recovering: bool) {
        let (state, block) = derive(self);
        if state == RunState::Cancelled && self.run.disposition.is_none() {
            self.run.disposition = Some(RunState::Cancelled);
            if let Some(cancel) = &mut self.run.cancel {
                cancel.confirmed_at = if recovering { None } else { Some(now) };
            }
        }
        if state != self.run.state {
            self.events.push(EventBody::RunState {
                from: self.run.state,
                to: state,
                block,
            });
            self.run.state = state;
        }
    }
}

/// The settle rule as a pure function of the stored rows.
pub(super) fn derive(a: &Agg) -> (RunState, Option<BlockKind>) {
    use RunState as S;
    use TaskState as T;
    if let Some(done) = a.run.disposition {
        return (done, None);
    }
    if a.approval_pending {
        return (S::Applying, None);
    }
    let busy = a.busy();
    if a.run.cancel.is_some() {
        return (if busy { S::Cancelling } else { S::Cancelled }, None);
    }
    if a.run.interrupted {
        return (S::Interrupted, None);
    }
    if a.task(TaskRole::Verification).state == T::Succeeded {
        return (S::Verified, None);
    }
    let stopped = a
        .tasks
        .iter()
        .any(|t| matches!(t.state, T::Failed | T::Lost | T::Cancelled));
    let refused = a.refused_join();
    if stopped || refused.is_some() {
        let kind = if let Some(join) = refused {
            join.problems
                .first()
                .map_or(BlockKind::TaskFailed, |p| p.kind)
        } else {
            let first = a.task(TaskRole::Implementation).state;
            let second = a.task(TaskRole::Regression).state;
            let partial = |failed: T, other: T| {
                failed == T::Failed && matches!(other, T::Succeeded | T::Running | T::Ready)
            };
            let missing =
                |done: T, other: T| done == T::Succeeded && matches!(other, T::Lost | T::Cancelled);
            if partial(first, second) || partial(second, first) {
                BlockKind::PartialFailure
            } else if missing(first, second) || missing(second, first) {
                BlockKind::MissingCounterpart
            } else {
                BlockKind::TaskFailed
            }
        };
        return (S::Blocked, Some(kind));
    }
    if a.run.hold {
        return (if busy { S::Pausing } else { S::Paused }, None);
    }
    (S::Running, None)
}

pub(super) fn active(a: &Agg) -> bool {
    matches!(
        a.run.state,
        RunState::Running | RunState::Pausing | RunState::Cancelling | RunState::Applying
    ) || a.busy()
}

// Loading.

const RUN_COLUMNS: &str = "id, project, created_at, updated_at, base_revision, base_fingerprint, \
    base_snapshot, proposal, spec, writes, state, hold, interrupted, cancel, rejection, \
    disposition, rechecks, superseded_by, last_seq";

pub(super) fn load_run(c: &Connection, id: &str) -> R<Option<RunRow>> {
    type Raw = (
        (String, String, i64, i64, i64, String),
        (String, String, String, String, String, bool, bool),
        (Option<String>, Option<String>, Option<String>),
        (Option<String>, Option<String>, i64),
    );
    let raw: Option<Raw> = c
        .query_row(
            &format!("SELECT {RUN_COLUMNS} FROM runs WHERE id=?1"),
            [id],
            |r| {
                Ok((
                    (
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ),
                    (
                        r.get(6)?,
                        r.get(7)?,
                        r.get(8)?,
                        r.get(9)?,
                        r.get(10)?,
                        r.get(11)?,
                        r.get(12)?,
                    ),
                    (r.get(13)?, r.get(14)?, r.get(15)?),
                    (r.get(16)?, r.get(17)?, r.get(18)?),
                ))
            },
        )
        .optional()?;
    let Some((a, b, c3, d)) = raw else {
        return Ok(None);
    };
    Ok(Some(RunRow {
        id: a.0,
        project: a.1,
        created_at: unsql(a.2),
        updated_at: unsql(a.3),
        base_revision: unsql(a.4),
        base_fingerprint: a.5,
        base: unjson(&b.0)?,
        proposal: unjson(&b.1)?,
        spec: unjson(&b.2)?,
        writes: unjson(&b.3)?,
        state: from_name(&b.4)?,
        hold: b.5,
        interrupted: b.6,
        cancel: opt_json(c3.0)?,
        rejection: opt_json(c3.1)?,
        disposition: c3.2.as_deref().map(from_name).transpose()?,
        rechecks: d.0,
        superseded_by: d.1,
        last_seq: unsql(d.2),
    }))
}

fn load_tasks(c: &Connection, run: &str) -> R<Vec<TaskRow>> {
    let mut stmt = c.prepare(
        "SELECT role, state, assignment, attempt, attempts FROM run_tasks WHERE run_id=?1",
    )?;
    let raw = stmt
        .query_map([run], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, u32>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut tasks = Vec::new();
    for (role, state, assignment, attempt, attempts) in raw {
        tasks.push(TaskRow {
            role: from_name(&role)?,
            state: from_name(&state)?,
            assignment: opt_json(assignment)?,
            attempt,
            attempts,
        });
    }
    tasks.sort_by_key(|t| t.role);
    Ok(tasks)
}

const ATTEMPT_COLUMNS: &str = "id, run_id, role, number, provider, model, state, packet_sha256, \
    queued_at, started_at, ended_at, pid, exit_code, failure";

type RawAttempt = (
    (String, String, String, u32, Option<String>, Option<String>),
    (String, Option<String>, i64, Option<i64>, Option<i64>),
    (Option<u32>, Option<i32>, Option<String>),
);

/// The columns as the database holds them. `attempt_of` decodes them, so that
/// a row that does not decode is damage, not a failed query.
fn raw_attempt(r: &rusqlite::Row<'_>) -> rusqlite::Result<RawAttempt> {
    Ok((
        (
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
        ),
        (r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?),
        (r.get(11)?, r.get(12)?, r.get(13)?),
    ))
}

fn attempt_of(raw: RawAttempt) -> R<AttemptRow> {
    let (a, b, c) = raw;
    Ok(AttemptRow {
        id: a.0,
        run_id: a.1,
        role: from_name(&a.2)?,
        number: a.3,
        provider: a.4.as_deref().map(from_name).transpose()?,
        model: a.5,
        state: from_name(&b.0)?,
        packet_sha256: b.1,
        queued_at: unsql(b.2),
        started_at: b.3.map(unsql),
        ended_at: b.4.map(unsql),
        pid: c.0,
        exit_code: c.1,
        failure: opt_json(c.2)?,
        fresh: false,
    })
}

fn load_attempts(c: &Connection, run: &str) -> R<Vec<AttemptRow>> {
    let mut stmt = c.prepare(&format!(
        "SELECT {ATTEMPT_COLUMNS} FROM run_attempts WHERE run_id=?1 ORDER BY rowid"
    ))?;
    let raw = stmt
        .query_map([run], raw_attempt)?
        .collect::<Result<Vec<_>, _>>()?;
    raw.into_iter().map(attempt_of).collect()
}

pub(super) fn load_attempt(c: &Connection, id: &str) -> R<Option<AttemptRow>> {
    let raw = c
        .query_row(
            &format!("SELECT {ATTEMPT_COLUMNS} FROM run_attempts WHERE id=?1"),
            [id],
            raw_attempt,
        )
        .optional()?;
    raw.map(attempt_of).transpose()
}

pub(super) fn latest_join(c: &Connection, run: &str) -> R<Option<Join>> {
    let text: Option<String> = c
        .query_row(
            "SELECT \"join\" FROM run_joins WHERE run_id=?1 ORDER BY rowid DESC LIMIT 1",
            [run],
            |r| r.get(0),
        )
        .optional()?;
    opt_json(text)
}

pub(super) fn latest_verification(c: &Connection, run: &str) -> R<Option<Verification>> {
    let text: Option<String> = c
        .query_row(
            "SELECT verification FROM run_verifications WHERE run_id=?1 ORDER BY rowid DESC LIMIT 1",
            [run],
            |r| r.get(0),
        )
        .optional()?;
    opt_json(text)
}

pub(super) fn load(c: &Connection, id: &str) -> R<Option<Agg>> {
    let Some(run) = load_run(c, id)? else {
        return Ok(None);
    };
    let pending: Option<String> = c
        .query_row(
            "SELECT history FROM run_approvals WHERE run_id=?1 AND state='pending'",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    // A pending approval that cannot be read makes the whole run damaged, so
    // that nothing ever applies it.
    if let Some(text) = &pending {
        unjson::<History>(text)?;
    }
    Ok(Some(Agg {
        tasks: load_tasks(c, id)?,
        attempts: load_attempts(c, id)?,
        join: latest_join(c, id)?,
        approval_pending: pending.is_some(),
        fresh: false,
        events: Vec::new(),
        packets: Vec::new(),
        run,
    }))
}

pub(super) fn result_of(c: &Connection, attempt: &str) -> R<Option<TaskResult>> {
    let text: Option<String> = c
        .query_row(
            "SELECT result FROM run_results WHERE attempt_id=?1",
            [attempt],
            |r| r.get(0),
        )
        .optional()?;
    opt_json(text)
}

pub(super) fn packet_of(c: &Connection, attempt: &str) -> R<Option<Packet>> {
    let text: Option<String> = c
        .query_row(
            "SELECT packet FROM run_packets WHERE attempt_id=?1",
            [attempt],
            |r| r.get(0),
        )
        .optional()?;
    opt_json(text)
}

/// Every observation of a project in `seq` order. A preview and a dispatch
/// pass this list to `context::build`, so they are byte-identical.
pub fn observations(db: &Connection, project: &str) -> anyhow::Result<Vec<Observation>> {
    let mut stmt =
        db.prepare("SELECT observation FROM run_observations WHERE project=?1 ORDER BY seq")?;
    let rows = stmt
        .query_map([project], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    rows.iter()
        .map(|text| {
            serde_json::from_str(text).map_err(|_| {
                anyhow::Error::new(Damage("A stored observation failed validation".into()))
            })
        })
        .collect()
}

pub(super) fn observed(db: &Connection, project: &str) -> R<Vec<Observation>> {
    Ok(observations(db, project)?)
}

// Views.

pub(super) fn summary(c: &Connection, a: &Agg, fingerprint: Option<&str>) -> R<RunSummary> {
    let (_, block) = derive(a);
    let passed = if a.task(TaskRole::Verification).state == TaskState::Succeeded {
        latest_verification(c, &a.run.id)?.map(|v| v.passed)
    } else {
        None
    };
    let run = &a.run;
    Ok(RunSummary {
        id: run.id.clone(),
        project: run.project.clone(),
        state: run.state,
        hold: run.hold,
        active: active(a),
        stale: !is_final(run.state) && fingerprint.is_some_and(|f| f != run.base_fingerprint),
        passed,
        block: if run.state == RunState::Blocked {
            block
        } else {
            None
        },
        created_at: run.created_at,
        updated_at: run.updated_at,
        base_revision: run.base_revision,
        base_fingerprint: run.base_fingerprint.clone(),
        proposal: run.proposal.clone(),
        last_seq: run.last_seq,
        rechecks: run.rechecks.clone(),
        superseded_by: run.superseded_by.clone(),
    })
}

fn attempt_view(c: &Connection, a: &AttemptRow) -> R<AttemptView> {
    Ok(AttemptView {
        id: a.id.clone(),
        role: a.role,
        number: a.number,
        provider: a.provider,
        model: a.model.clone(),
        state: a.state,
        packet_sha256: a.packet_sha256.clone(),
        queued_at: a.queued_at,
        started_at: a.started_at,
        ended_at: a.ended_at,
        pid: a.pid,
        exit_code: a.exit_code,
        failure: a.failure.clone(),
        result: if a.state == AttemptState::Succeeded {
            result_of(c, &a.id)?
        } else {
            None
        },
    })
}

fn side(c: &Connection, a: &Agg, role: TaskRole) -> R<Side> {
    let task = a.task(role);
    let attempt = a.current(role);
    Ok(Side {
        role,
        state: task.state,
        attempt: task.attempt.clone(),
        provider: task
            .assignment
            .as_ref()
            .map(|asg| asg.provider)
            .or_else(|| attempt.and_then(|x| x.provider)),
        failure: attempt.and_then(|x| x.failure.clone()),
        result: match attempt {
            Some(x) if x.state == AttemptState::Succeeded => result_of(c, &x.id)?,
            _ => None,
        },
    })
}

fn block_view(c: &Connection, a: &Agg, kind: BlockKind) -> R<Block> {
    let since: Option<i64> = c
        .query_row(
            "SELECT at FROM run_events WHERE run_id=?1 AND kind='run.state'
             AND json_extract(body,'$.to')='blocked' ORDER BY seq DESC LIMIT 1",
            [&a.run.id],
            |r| r.get(0),
        )
        .optional()?;
    let mut sides = Vec::new();
    for role in WORKERS {
        sides.push(side(c, a, role)?);
    }
    let verification = a.task(TaskRole::Verification);
    if matches!(
        verification.state,
        TaskState::Failed | TaskState::Lost | TaskState::Cancelled
    ) {
        sides.push(side(c, a, TaskRole::Verification)?);
    }
    Ok(Block {
        kind,
        since: since.map_or(a.run.updated_at, unsql),
        sides,
        problems: a
            .refused_join()
            .map(|j| j.problems.clone())
            .unwrap_or_default(),
    })
}

pub(super) fn approval_view(c: &Connection, run: &str) -> R<Option<Approval>> {
    let row: Option<(String, String, i64, String)> = c
        .query_row(
            "SELECT command, change_id, requested_at, state FROM run_approvals WHERE run_id=?1",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((command, change, requested_at, state)) = row else {
        return Ok(None);
    };
    let applied: Option<(i64, i64)> = if state == "applied" {
        c.query_row(
            "SELECT at, json_extract(body,'$.revision') FROM run_events
             WHERE run_id=?1 AND kind='run.approved' ORDER BY seq DESC LIMIT 1",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
    } else {
        None
    };
    Ok(Some(Approval {
        command,
        change,
        requested_at: unsql(requested_at),
        applied_at: applied.map(|x| unsql(x.0)),
        revision: applied.map(|x| unsql(x.1)),
    }))
}

pub(super) fn view(c: &Connection, a: &Agg, fingerprint: Option<&str>) -> R<RunView> {
    let run = summary(c, a, fingerprint)?;
    let block = match run.block {
        Some(kind) => Some(block_view(c, a, kind)?),
        None => None,
    };
    let mut attempts = Vec::new();
    for row in &a.attempts {
        attempts.push(attempt_view(c, row)?);
    }
    Ok(RunView {
        run,
        spec: a.run.spec.clone(),
        writes: a.run.writes.clone(),
        tasks: a
            .tasks
            .iter()
            .map(|t| TaskView {
                role: t.role,
                state: t.state,
                assignment: t.assignment.clone(),
                attempt: t.attempt.clone(),
                attempts: t.attempts,
            })
            .collect(),
        attempts,
        join: a.join.clone(),
        verification: latest_verification(c, &a.run.id)?,
        block,
        cancel: a.run.cancel.clone(),
        approval: approval_view(c, &a.run.id)?,
        rejection: a.run.rejection.clone(),
    })
}

/// Existing project, or `not_found`. Does not read the project file.
pub(super) fn known_project(store: &crate::store::Store, project: &str) -> R<()> {
    if !valid_id(project) {
        return Err(invalid("Invalid project ID"));
    }
    let known = store
        .list()
        .map_err(internal)?
        .iter()
        .any(|(id, _)| id == project);
    if known {
        Ok(())
    } else {
        Err(not_found("Unknown project"))
    }
}

/// The run, when it exists and belongs to the project.
pub(super) fn owned(c: &Connection, project: &str, run: &str) -> R<Agg> {
    if !valid_id(run) {
        return Err(invalid("Invalid run ID"));
    }
    match load(c, run)? {
        Some(agg) if agg.run.project == project => Ok(agg),
        _ => Err(not_found("Unknown run")),
    }
}

pub(super) fn events_after(
    c: &Connection,
    run: &str,
    after: u64,
    limit: u32,
) -> R<(Vec<RunEvent>, bool)> {
    let mut stmt = c.prepare(
        "SELECT seq, at, body FROM run_events WHERE run_id=?1 AND seq>?2 ORDER BY seq LIMIT ?3",
    )?;
    let raw = stmt
        .query_map(params![run, sql(after), i64::from(limit) + 1], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let more = raw.len() > limit as usize;
    let mut events = Vec::new();
    for (seq, at, body) in raw.into_iter().take(limit as usize) {
        events.push(RunEvent {
            run: run.to_owned(),
            seq: unsql(seq),
            at: unsql(at),
            event: unjson(&body)?,
        });
    }
    Ok((events, more))
}
