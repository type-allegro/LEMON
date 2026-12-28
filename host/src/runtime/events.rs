//! What launcher events do to the ledger, and the join and the verification.
use super::{
    methods::Runtime,
    pure::{self, Fixed, Made, facts, validate_reply},
    rows::{self, R, internal, json, now, sql},
    unit::Unit,
    *,
};
use crate::{
    domain::{self, Blueprint, digest},
    store::Store,
};
use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;

/// Failure text from a launcher never carries the data folder.
fn scrub(text: &str, root: &Path) -> String {
    let mut out = text.to_owned();
    let plain = root.to_string_lossy().into_owned();
    let trimmed = plain.trim_start_matches(r"\\?\").to_owned();
    for base in [plain, trimmed] {
        if base.is_empty() {
            continue;
        }
        for variant in [
            base.clone(),
            base.replace('\\', "/"),
            base.replace('/', "\\"),
        ] {
            out = out.replace(&variant, "<data folder>");
        }
    }
    out.chars().take(500).collect()
}

fn artifact_bytes(c: &Connection, attempt: &str, path: &str) -> R<Option<Vec<u8>>> {
    Ok(c.query_row(
        "SELECT bytes FROM run_artifacts WHERE attempt_id=?1 AND path=?2",
        params![attempt, path],
        |r| r.get(0),
    )
    .optional()?)
}

impl Runtime {
    /// Applies one launcher event under the host's lock.
    pub fn apply(&mut self, store: &mut Store, event: LaunchEvent) -> R<()> {
        let id = match &event {
            LaunchEvent::Started { attempt, .. } | LaunchEvent::Ended { attempt, .. } => {
                attempt.clone()
            }
        };
        let Some(row) = rows::load_attempt(store.db(), &id)? else {
            return Ok(());
        };
        if row.role == TaskRole::Verification {
            return Ok(());
        }
        let mut unit = Unit::begin(store.db_mut(), &row.run_id, now())?;
        let changed = match event {
            LaunchEvent::Started {
                attempt,
                pid,
                started_at,
            } => unit.started(&attempt, pid, started_at),
            LaunchEvent::Ended {
                attempt,
                ended_at,
                exit_code,
                exit,
            } => unit.ended(&attempt, ended_at, exit_code, exit, &self.root)?,
        };
        if !changed {
            return Ok(());
        }
        unit.flush()?;
        let post = unit.commit()?;
        self.after(store, post)
    }
}

impl Unit<'_> {
    fn started(&mut self, id: &str, pid: Option<u32>, started_at: u64) -> bool {
        let Some(row) = self.a.attempt_mut(id) else {
            return false;
        };
        if row.state != AttemptState::Queued {
            return false;
        }
        row.state = AttemptState::Running;
        row.started_at = Some(started_at);
        row.pid = pid;
        let role = row.role;
        let task = self.a.task_mut(role);
        if task.attempt.as_deref() == Some(id) && task.state == TaskState::Ready {
            task.state = TaskState::Running;
        }
        self.a.push(EventBody::AttemptStarted {
            attempt: id.to_owned(),
            task: role,
            pid,
            started_at,
        });
        true
    }

    /// Ends a worker attempt in failure: the task fails and the runtime observes it.
    fn fail(
        &mut self,
        id: &str,
        ended_at: u64,
        exit_code: Option<i32>,
        failure: Failure,
        root: &Path,
    ) -> R<()> {
        let failure = Failure {
            message: scrub(&failure.message, root),
            ..failure
        };
        let role = self
            .a
            .attempt(id)
            .map(|a| a.role)
            .ok_or_else(|| internal(()))?;
        self.end(id, AttemptState::Failed, ended_at, exit_code, Some(failure));
        if self.a.task(role).attempt.as_deref() == Some(id) {
            self.set_task(role, TaskState::Failed);
        }
        self.observe_failure(id, false)
    }

    /// Returns true when the ledger changed.
    fn ended(
        &mut self,
        id: &str,
        ended_at: u64,
        exit_code: Option<i32>,
        exit: WorkerExit,
        root: &Path,
    ) -> R<bool> {
        let Some(row) = self.a.attempt(id) else {
            return Ok(false);
        };
        let (state, role) = (row.state, row.role);
        let current = self.a.task(role).attempt.as_deref() == Some(id);
        match state {
            AttemptState::Succeeded | AttemptState::Failed => {
                self.dropped(id, DropReason::Duplicate);
            }
            AttemptState::Cancelled | AttemptState::Lost => {
                self.dropped(id, DropReason::Late);
            }
            AttemptState::Queued => match exit {
                WorkerExit::Failed(failure) => self.fail(id, ended_at, exit_code, failure, root)?,
                _ => self.dropped(id, DropReason::Late),
            },
            AttemptState::Running => match exit {
                WorkerExit::Replied(text) => {
                    self.replied(id, role, ended_at, exit_code, &text, root)?;
                }
                WorkerExit::Failed(failure) => self.fail(id, ended_at, exit_code, failure, root)?,
                WorkerExit::Stopped => {
                    let failure = Failure {
                        kind: FailureKind::NoReply,
                        message: "The worker stopped without a reply.".to_owned(),
                    };
                    self.fail(id, ended_at, exit_code, failure, root)?;
                }
            },
            AttemptState::Stopping => {
                self.end(id, AttemptState::Cancelled, ended_at, exit_code, None);
                if current {
                    self.set_task(role, TaskState::Cancelled);
                }
                if matches!(exit, WorkerExit::Replied(_)) {
                    self.dropped(id, DropReason::Late);
                }
            }
        }
        Ok(true)
    }

    /// A reply arrived for a running attempt: validate, materialize, join.
    fn replied(
        &mut self,
        id: &str,
        role: TaskRole,
        ended_at: u64,
        exit_code: Option<i32>,
        text: &str,
        root: &Path,
    ) -> R<()> {
        let packet = rows::packet_of(self.conn(), id)?.ok_or_else(|| internal(()))?;
        let packet_facts = facts(&packet.body).ok_or_else(|| internal(()))?;
        let made = validate_reply(text, &packet_facts)
            .and_then(|reply| pure::materialize(&self.a.run, role, id, reply, &packet_facts.cases));
        let Made { result, files } = match made {
            Ok(made) => made,
            Err(failure) => return self.fail(id, ended_at, exit_code, failure, root),
        };
        self.tx.execute(
            "INSERT INTO run_results (attempt_id, digest, result) VALUES (?1, ?2, ?3)",
            params![id, result.digest, json(&result)?],
        )?;
        for (path, bytes) in &files {
            self.tx.execute(
                "INSERT INTO run_artifacts (attempt_id, path, sha256, bytes) VALUES (?1, ?2, ?3, ?4)",
                params![id, path, digest(bytes), bytes],
            )?;
        }
        self.a.push(EventBody::ResultStored {
            attempt: id.to_owned(),
            task: role,
            digest: result.digest.clone(),
            artifacts: result.artifacts.clone(),
        });
        self.end(id, AttemptState::Succeeded, ended_at, exit_code, None);
        if self.a.task(role).attempt.as_deref() == Some(id) {
            self.set_task(role, TaskState::Succeeded);
        }
        self.join_if_both()
    }

    /// The join runs in the transaction that stores the second worker success.
    fn join_if_both(&mut self) -> R<()> {
        let both = [TaskRole::Implementation, TaskRole::Regression]
            .iter()
            .all(|&role| self.task_state(role) == TaskState::Succeeded);
        if !both {
            return Ok(());
        }
        let current = |role| self.a.task(role).attempt.clone();
        let (Some(first), Some(second)) = (
            current(TaskRole::Implementation),
            current(TaskRole::Regression),
        ) else {
            return Ok(());
        };
        let load = |id: &str| -> R<TaskResult> {
            rows::result_of(self.conn(), id)?.ok_or_else(|| internal(()))
        };
        let (implementation, regression) = (load(&first)?, load(&second)?);
        let run = &self.a.run;
        let (problems, joined) = pure::join(
            &Fixed {
                fingerprint: &run.base_fingerprint,
                proposal_digest: &run.spec.proposal_digest,
                proposal: &run.proposal,
                writes: &run.writes,
            },
            &implementation,
            &regression,
        );
        let join = Join {
            id: domain::id(JOIN_PREFIX),
            implementation: first,
            regression: second,
            accepted: joined.is_some(),
            problems,
            digest: joined,
            at: self.now,
        };
        self.tx.execute(
            "INSERT INTO run_joins (id, run_id, at, \"join\") VALUES (?1, ?2, ?3, ?4)",
            params![join.id, self.a.run.id, sql(self.now), json(&join)?],
        )?;
        self.a.join = Some(join.clone());
        let accepted = join.accepted;
        self.a.push(EventBody::JoinRecorded { join });
        // A verification task that was cancelled stays cancelled. Only
        // `run.retry` or `run.assign` leaves that state (docs/runtime.md, section 4).
        if accepted && self.task_state(TaskRole::Verification) == TaskState::Pending {
            self.queue(TaskRole::Verification, None);
        }
        Ok(())
    }

    /// The host begins evaluating. False when this attempt may not start now.
    pub fn begin_verification(&mut self, id: &str) -> R<bool> {
        let run = &self.a.run;
        let startable = matches!(run.state, RunState::Running | RunState::Blocked)
            && !run.hold
            && !run.interrupted
            && run.disposition.is_none();
        let queued = self
            .a
            .attempt(id)
            .is_some_and(|a| a.state == AttemptState::Queued && a.role == TaskRole::Verification);
        if !(startable && queued && self.task_state(TaskRole::Verification) == TaskState::Ready) {
            return Ok(false);
        }
        let (pid, at) = (std::process::id(), self.now);
        let row = self.a.attempt_mut(id).ok_or_else(|| internal(()))?;
        row.state = AttemptState::Running;
        row.started_at = Some(at);
        row.pid = Some(pid);
        self.set_task(TaskRole::Verification, TaskState::Running);
        self.a.push(EventBody::AttemptStarted {
            attempt: id.to_owned(),
            task: TaskRole::Verification,
            pid: Some(pid),
            started_at: at,
        });
        Ok(true)
    }

    fn check(&self) -> Result<(String, pure::Checked), Failure> {
        let broken = || Failure {
            kind: FailureKind::EvaluationFailed,
            message: "The joined candidate could not be evaluated.".to_owned(),
        };
        let join = self.a.accepted_join().ok_or_else(broken)?;
        let candidate = artifact_bytes(self.conn(), &join.implementation, "candidate.json")
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Blueprint>(&bytes).ok())
            .ok_or_else(broken)?;
        let cases = artifact_bytes(self.conn(), &join.regression, "cases.json")
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
            .ok_or_else(broken)?;
        let checked = pure::verify(&self.a.run, &candidate, &cases).map_err(|_| broken())?;
        Ok((join.id.clone(), checked))
    }

    /// Verification of docs/runtime.md, section 2, inside this transaction.
    pub fn evaluate(&mut self, id: &str) -> R<()> {
        let role = TaskRole::Verification;
        match self.check() {
            Err(failure) => {
                self.end(id, AttemptState::Failed, self.now, None, Some(failure));
                self.set_task(role, TaskState::Failed);
            }
            Ok((join, checked)) => {
                let mut observations = Vec::new();
                for observation in checked.failed {
                    observations.push(self.observe(observation, Some(id))?);
                }
                let verification = Verification {
                    attempt: id.to_owned(),
                    join,
                    passed: checked.passed,
                    checks: checked.checks,
                    observations,
                    at: self.now,
                };
                self.tx.execute(
                    "INSERT INTO run_verifications (attempt_id, run_id, verification) VALUES (?1, ?2, ?3)",
                    params![id, self.a.run.id, json(&verification)?],
                )?;
                self.a
                    .push(EventBody::VerificationRecorded { verification });
                self.end(id, AttemptState::Succeeded, self.now, None, None);
                self.set_task(role, TaskState::Succeeded);
            }
        }
        Ok(())
    }
}
