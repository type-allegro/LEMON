//! One transaction over one run: the unit of work behind every state change.
use super::{
    rows::{self, Agg, AttemptRow, R, RunRow, TaskRow, internal, json, name, sql},
    *,
};
use crate::domain::{self, Observation, Packet, Proposal};
use rusqlite::{Connection, Transaction, TransactionBehavior, params};

pub(super) struct Unit<'c> {
    pub tx: Transaction<'c>,
    pub a: Agg,
    pub now: u64,
    /// Successor runs created by this transaction.
    pub extra: Vec<Agg>,
    /// Attempts whose process must be told to stop once the transaction is durable.
    pub signals: Vec<String>,
    /// Settle as a host start does (a requested cancel stays unconfirmed).
    pub recovering: bool,
}

/// What the caller does after the transaction is durable.
pub(super) struct Post {
    pub run: String,
    pub extra: Vec<String>,
    pub signals: Vec<String>,
}

fn immediate(db: &mut Connection) -> R<Transaction<'_>> {
    Ok(db.transaction_with_behavior(TransactionBehavior::Immediate)?)
}

impl<'c> Unit<'c> {
    /// Opens an IMMEDIATE transaction and loads the run inside it.
    pub fn begin(db: &'c mut Connection, id: &str, now: u64) -> R<Self> {
        let tx = immediate(db)?;
        let a = rows::load(&tx, id)?.ok_or_else(|| rows::not_found("Unknown run"))?;
        Ok(Self {
            tx,
            a,
            now,
            extra: Vec::new(),
            signals: Vec::new(),
            recovering: false,
        })
    }

    /// Opens an IMMEDIATE transaction for a run that does not exist yet.
    pub fn begin_new(db: &'c mut Connection, a: Agg, now: u64) -> R<Self> {
        Ok(Self {
            tx: immediate(db)?,
            a,
            now,
            extra: Vec::new(),
            signals: Vec::new(),
            recovering: false,
        })
    }

    pub fn conn(&self) -> &Connection {
        &self.tx
    }

    pub fn task_state(&self, role: TaskRole) -> TaskState {
        self.a.task(role).state
    }

    pub fn set_task(&mut self, role: TaskRole, state: TaskState) {
        self.a.task_mut(role).state = state;
    }

    pub fn queue(&mut self, role: TaskRole, packet: Option<Packet>) -> String {
        self.a.queue(role, packet, self.now)
    }

    /// Ends an attempt and appends `attempt.ended`.
    pub fn end(
        &mut self,
        id: &str,
        state: AttemptState,
        ended_at: u64,
        exit_code: Option<i32>,
        failure: Option<Failure>,
    ) {
        let Some(row) = self.a.attempt_mut(id) else {
            return;
        };
        row.state = state;
        row.ended_at = Some(ended_at);
        row.exit_code = exit_code;
        row.failure = failure.clone();
        let event = EventBody::AttemptEnded {
            attempt: row.id.clone(),
            task: row.role,
            state,
            started_at: row.started_at,
            ended_at,
            pid: row.pid,
            exit_code,
            failure,
        };
        self.a.push(event);
    }

    pub fn dropped(&mut self, id: &str, reason: DropReason) {
        if let Some(role) = self.a.attempt(id).map(|a| a.role) {
            self.a.push(EventBody::AttemptDropped {
                attempt: id.to_owned(),
                task: role,
                reason,
            });
        }
    }

    /// Records an observation and appends `observation.recorded`.
    pub fn observe(&mut self, mut observation: Observation, attempt: Option<&str>) -> R<String> {
        observation.id = domain::id(OBSERVATION_PREFIX);
        self.tx.execute(
            "INSERT INTO run_observations (id, project, fingerprint, run_id, attempt_id, observation)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                observation.id,
                self.a.run.project,
                observation.fingerprint,
                self.a.run.id,
                attempt,
                json(&observation)?
            ],
        )?;
        let id = observation.id.clone();
        self.a.push(EventBody::ObservationRecorded { observation });
        Ok(id)
    }

    /// The runtime's observation for a worker attempt that failed or was lost.
    pub fn observe_failure(&mut self, id: &str, lost: bool) -> R<()> {
        let Some(row) = self.a.attempt(id) else {
            return Ok(());
        };
        let provider = row.provider.map(|p| name(&p)).unwrap_or_default();
        let message = if lost {
            format!(
                "{} attempt {} with {provider} was lost when the host stopped.",
                rows::role_title(row.role),
                row.number
            )
        } else {
            let kind = row
                .failure
                .as_ref()
                .map(|f| name(&f.kind))
                .unwrap_or_default();
            format!(
                "{} attempt {} with {provider} failed: {kind}.",
                rows::role_title(row.role),
                row.number
            )
        };
        let observation = Observation {
            id: String::new(),
            node: self.a.run.proposal.node.clone(),
            author: "runtime".to_owned(),
            message,
            fingerprint: self.a.run.base_fingerprint.clone(),
            case_id: None,
            expected: None,
            observed: None,
        };
        self.observe(observation, Some(id)).map(|_| ())
    }

    /// Cancels a queued attempt, or asks a running one to stop. Returns true when
    /// something changed. Never touches a finished attempt.
    pub fn cancel_attempt(&mut self, id: &str) -> bool {
        let Some(state) = self.a.attempt(id).map(|a| a.state) else {
            return false;
        };
        match state {
            AttemptState::Queued => {
                self.end(id, AttemptState::Cancelled, self.now, None, None);
                // A launcher may already hold the request.
                self.signals.push(id.to_owned());
                true
            }
            AttemptState::Running => {
                let role = {
                    let row = self.a.attempt_mut(id).expect("known attempt");
                    row.state = AttemptState::Stopping;
                    row.role
                };
                self.a.push(EventBody::AttemptStopping {
                    attempt: id.to_owned(),
                    task: role,
                });
                self.signals.push(id.to_owned());
                true
            }
            _ => false,
        }
    }

    /// Run-level or task-level cancel of one task: queued attempts end
    /// `cancelled`, running ones become `stopping`.
    pub fn cancel_task(&mut self, role: TaskRole) {
        let state = self.task_state(role);
        let attempt = self.a.task(role).attempt.clone();
        match state {
            TaskState::Ready | TaskState::Pending => {
                if let Some(id) = attempt.filter(|id| {
                    self.a
                        .attempt(id)
                        .is_some_and(|a| a.state == AttemptState::Queued)
                }) {
                    self.cancel_attempt(&id);
                }
                self.set_task(role, TaskState::Cancelled);
            }
            TaskState::Running => {
                if let Some(id) = attempt {
                    self.cancel_attempt(&id);
                }
                self.set_task(role, TaskState::Stopping);
            }
            _ => {}
        }
    }

    /// Writes one accepted command's outcome into `run_commands`.
    pub fn store_command(&self, method: &str, command: &str, digest: &str, result: &str) -> R<()> {
        self.tx.execute(
            "INSERT INTO run_commands (command, method, digest, run_id, at, result)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                command,
                method,
                digest,
                self.a.run.id,
                sql(self.now),
                result
            ],
        )?;
        Ok(())
    }

    /// Settles every run of this transaction and writes rows and events.
    pub fn flush(&mut self) -> R<()> {
        self.a.settle(self.now, self.recovering);
        write(&self.tx, &mut self.a, self.now)?;
        for extra in &mut self.extra {
            write(&self.tx, extra, self.now)?;
        }
        Ok(())
    }

    pub fn view(&self, fingerprint: Option<&str>) -> R<RunView> {
        rows::view(&self.tx, &self.a, fingerprint)
    }

    pub fn commit(self) -> R<Post> {
        self.tx.commit()?;
        Ok(Post {
            run: self.a.run.id,
            extra: self.extra.into_iter().map(|a| a.run.id).collect(),
            signals: self.signals,
        })
    }
}

impl Agg {
    /// Creates attempt `n + 1` of a task, `queued`, with its frozen packet.
    pub fn queue(&mut self, role: TaskRole, packet: Option<Packet>, now: u64) -> String {
        let id = domain::id(ATTEMPT_PREFIX);
        let run_id = self.run.id.clone();
        let task = self.task_mut(role);
        task.attempts += 1;
        task.state = TaskState::Ready;
        task.attempt = Some(id.clone());
        let number = task.attempts;
        let assignment = task.assignment.clone();
        let row = AttemptRow {
            id: id.clone(),
            run_id,
            role,
            number,
            provider: assignment.as_ref().map(|a| a.provider),
            model: assignment.and_then(|a| a.model),
            state: AttemptState::Queued,
            packet_sha256: packet.as_ref().map(|p| p.sha256.clone()),
            queued_at: now,
            started_at: None,
            ended_at: None,
            pid: None,
            exit_code: None,
            failure: None,
            fresh: true,
        };
        self.push(EventBody::AttemptQueued {
            attempt: id.clone(),
            task: role,
            number,
            provider: row.provider,
            model: row.model.clone(),
            packet_sha256: row.packet_sha256.clone(),
        });
        self.attempts.push(row);
        if let Some(packet) = packet {
            self.packets.push((id.clone(), packet));
        }
        id
    }
}

/// A new task row for a run that does not exist yet.
pub(super) fn new_task(role: TaskRole, assignment: Option<Assignment>) -> TaskRow {
    TaskRow {
        role,
        state: if role == TaskRole::Verification {
            TaskState::Pending
        } else {
            TaskState::Ready
        },
        assignment,
        attempt: None,
        attempts: 0,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn new_run(
    project: &str,
    base: crate::domain::Blueprint,
    proposal: Proposal,
    spec: RunSpec,
    writes: Writes,
    hold: bool,
    rechecks: Option<String>,
    now: u64,
) -> RunRow {
    RunRow {
        id: domain::id(RUN_PREFIX),
        project: project.to_owned(),
        created_at: now,
        updated_at: now,
        base_revision: base.revision,
        base_fingerprint: base.fingerprint(),
        base,
        proposal,
        spec,
        writes,
        state: RunState::Running,
        hold,
        interrupted: false,
        cancel: None,
        rejection: None,
        disposition: None,
        rechecks,
        superseded_by: None,
        last_seq: 0,
    }
}

/// Writes the run, its tasks, attempts, packets and pending events.
fn write(tx: &Connection, a: &mut Agg, now: u64) -> R<()> {
    let run = &mut a.run;
    for event in std::mem::take(&mut a.events) {
        run.last_seq += 1;
        let value = serde_json::to_value(&event)?;
        let kind = value["kind"]
            .as_str()
            .ok_or_else(|| internal(()))?
            .to_owned();
        tx.execute(
            "INSERT INTO run_events (run_id, seq, at, kind, body) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![run.id, sql(run.last_seq), sql(now), kind, json(&event)?],
        )?;
    }
    run.updated_at = now;
    if a.fresh {
        tx.execute(
            "INSERT INTO runs (id, project, created_at, updated_at, base_revision, base_fingerprint,
                base_snapshot, proposal, spec, writes, state, hold, interrupted, cancel, rejection,
                disposition, rechecks, superseded_by, last_seq)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                run.id,
                run.project,
                sql(run.created_at),
                sql(run.updated_at),
                sql(run.base_revision),
                run.base_fingerprint,
                json(&run.base)?,
                json(&run.proposal)?,
                json(&run.spec)?,
                json(&run.writes)?,
                name(&run.state),
                run.hold,
                run.interrupted,
                run.cancel.as_ref().map(json).transpose()?,
                run.rejection.as_ref().map(json).transpose()?,
                run.disposition.map(|d| name(&d)),
                run.rechecks,
                run.superseded_by,
                sql(run.last_seq),
            ],
        )?;
        a.fresh = false;
    } else {
        tx.execute(
            "UPDATE runs SET updated_at=?2, state=?3, hold=?4, interrupted=?5, cancel=?6,
                rejection=?7, disposition=?8, superseded_by=?9, last_seq=?10 WHERE id=?1",
            params![
                run.id,
                sql(run.updated_at),
                name(&run.state),
                run.hold,
                run.interrupted,
                run.cancel.as_ref().map(json).transpose()?,
                run.rejection.as_ref().map(json).transpose()?,
                run.disposition.map(|d| name(&d)),
                run.superseded_by,
                sql(run.last_seq),
            ],
        )?;
    }
    for task in &a.tasks {
        tx.execute(
            "INSERT INTO run_tasks (run_id, role, state, assignment, attempt, attempts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(run_id, role) DO UPDATE SET state=?3, assignment=?4, attempt=?5, attempts=?6",
            params![
                a.run.id,
                name(&task.role),
                name(&task.state),
                task.assignment.as_ref().map(json).transpose()?,
                task.attempt,
                task.attempts,
            ],
        )?;
    }
    for row in &mut a.attempts {
        let failure = row.failure.as_ref().map(json).transpose()?;
        if row.fresh {
            tx.execute(
                "INSERT INTO run_attempts (id, run_id, role, number, provider, model, state,
                    packet_sha256, queued_at, started_at, ended_at, pid, exit_code, failure)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    row.id,
                    row.run_id,
                    name(&row.role),
                    row.number,
                    row.provider.map(|p| name(&p)),
                    row.model,
                    name(&row.state),
                    row.packet_sha256,
                    sql(row.queued_at),
                    row.started_at.map(sql),
                    row.ended_at.map(sql),
                    row.pid,
                    row.exit_code,
                    failure,
                ],
            )?;
            row.fresh = false;
        } else {
            tx.execute(
                "UPDATE run_attempts SET state=?2, started_at=?3, ended_at=?4, pid=?5,
                    exit_code=?6, failure=?7 WHERE id=?1",
                params![
                    row.id,
                    name(&row.state),
                    row.started_at.map(sql),
                    row.ended_at.map(sql),
                    row.pid,
                    row.exit_code,
                    failure,
                ],
            )?;
        }
    }
    for (attempt, packet) in std::mem::take(&mut a.packets) {
        tx.execute(
            "INSERT INTO run_packets (attempt_id, sha256, packet) VALUES (?1, ?2, ?3)",
            params![attempt, packet.sha256, json(&packet)?],
        )?;
    }
    Ok(())
}
