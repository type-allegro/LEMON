//! The fourteen `run.*` methods (docs/runtime.md, section 5) and the scheduler.
use super::{
    pure::{build_packet, facts, proposal_digest, record_write},
    rows::{
        self, Agg, R, conflict, internal, invalid, is_final, json, known_project, not_found, now,
        observed, owned, stale, unjson,
    },
    unit::{Post, Unit, new_run, new_task},
    *,
};
use crate::{
    api::change_of,
    context,
    domain::{Blueprint, History, Observation, Packet, Proposal, Provider, digest, valid_id},
    edit, policy,
    store::Store,
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Serialize, de::DeserializeOwned};
use std::{collections::HashMap, path::PathBuf, sync::Arc};

/// The run ledger. It owns no database: every call is handed the host's one
/// `Store`, so that the project API and the runtime share it under one lock.
pub struct Runtime {
    pub(super) root: PathBuf,
    pub(super) launcher: Arc<dyn Launcher>,
    pub(super) events: mpsc::UnboundedSender<LaunchEvent>,
    /// Cancel channels of the attempts handed to the launcher.
    pub(super) live: HashMap<String, watch::Sender<bool>>,
}

const DEFAULT_LIST: u32 = 100;
const MAX_LIST: u32 = 500;
const DEFAULT_EVENTS: u32 = 200;
const MAX_EVENTS: u32 = 1000;
const MAX_REASON: usize = 500;
const MODEL_BYTES: usize = 64;

fn params_digest<P: Serialize>(params: &P) -> R<String> {
    let value = serde_json::to_value(params)?;
    Ok(digest(&serde_json::to_vec(&value)?))
}

/// The stored outcome of an earlier accepted command, `conflict` when the ID
/// was used for anything else.
fn replay<T: DeserializeOwned>(
    c: &Connection,
    method: &str,
    command: &str,
    params: &str,
) -> R<Option<T>> {
    if !valid_id(command) {
        return Err(invalid("Invalid command ID"));
    }
    let stored: Option<(String, String, String)> = c
        .query_row(
            "SELECT method, digest, result FROM run_commands WHERE command=?1",
            [command],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    match stored {
        None => Ok(None),
        Some((m, d, result)) if m == method && d == params => Ok(Some(unjson(&result)?)),
        Some(_) => Err(conflict(
            "This command ID was already used with different content",
        )),
    }
}

/// The project as it is now, `not_found` or `damaged` when it cannot be used.
fn project_state(store: &mut Store, project: &str) -> R<Blueprint> {
    known_project(store, project)?;
    store.load(project).map_err(rows::damaged)
}

/// The project's current fingerprint, `None` when its file cannot be read.
fn fingerprint(store: &mut Store, project: &str) -> Option<String> {
    store.load(project).ok().map(|b| b.fingerprint())
}

fn model_ok(assignment: &Assignment) -> R<()> {
    match (&assignment.provider, &assignment.model) {
        (_, None) => Ok(()),
        (Provider::Local, Some(_)) => Err(rows::refuse(
            RefusalKind::Unsupported,
            "The local worker does not take a model",
        )),
        (_, Some(model)) => {
            if (1..=MODEL_BYTES).contains(&model.len())
                && model
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            {
                Ok(())
            } else {
                Err(invalid("The model name is not valid"))
            }
        }
    }
}

fn check_expect(packet: &Packet, expect: &str) -> R<()> {
    if packet.sha256 == expect {
        Ok(())
    } else {
        Err(stale(
            "The context changed since it was previewed. Preview it again",
        ))
    }
}

/// What a new run is made from.
pub(super) struct NewRun<'a> {
    pub project: &'a str,
    pub current: &'a Blueprint,
    pub proposal: &'a Proposal,
    pub implementation: &'a Assignment,
    pub regression: &'a Assignment,
    pub excluded: &'a [String],
    pub budget: usize,
    pub expect: &'a Expect,
    pub hold: bool,
    pub rechecks: Option<String>,
}

/// Creates a run exactly as `run.start` does. Nothing is written yet.
pub(super) fn build_new(n: &NewRun<'_>, observations: &[Observation], now: u64) -> R<Agg> {
    policy::impact(n.current, n.proposal).map_err(|e| invalid(e.to_string()))?;
    model_ok(n.implementation)?;
    model_ok(n.regression)?;
    let spec = RunSpec {
        focus: n.proposal.node.clone(),
        proposal_digest: proposal_digest(n.proposal),
        excluded: n.excluded.to_vec(),
        budget: n.budget,
    };
    let make = |role: TaskRole, assignment: &Assignment| {
        build_packet(
            n.current,
            &spec,
            n.proposal,
            role,
            assignment.provider,
            observations,
        )
        .map_err(|e| invalid(e.to_string()))
    };
    let implementation = make(TaskRole::Implementation, n.implementation)?;
    let regression = make(TaskRole::Regression, n.regression)?;
    check_expect(&implementation, &n.expect.implementation)?;
    check_expect(&regression, &n.expect.regression)?;
    let allowed = |packet: &Packet| {
        facts(&packet.body)
            .map(|f| f.writes)
            .ok_or_else(|| internal(()))
    };
    let mut implementation_writes = allowed(&implementation)?;
    // A packet frozen by an earlier version names the module only.
    let record = record_write(n.proposal);
    if !implementation_writes.contains(&record) {
        implementation_writes.push(record);
    }
    let writes = Writes {
        implementation: implementation_writes,
        regression: allowed(&regression)?,
    };
    let row = new_run(
        n.project,
        n.current.clone(),
        n.proposal.clone(),
        spec,
        writes,
        n.hold,
        n.rechecks.clone(),
        now,
    );
    let mut agg = Agg {
        events: vec![EventBody::RunCreated {
            project: n.project.to_owned(),
            base_revision: row.base_revision,
            base_fingerprint: row.base_fingerprint.clone(),
            proposal: n.proposal.clone(),
            implementation: n.implementation.clone(),
            regression: n.regression.clone(),
            rechecks: n.rechecks.clone(),
        }],
        run: row,
        tasks: vec![
            new_task(TaskRole::Implementation, Some(n.implementation.clone())),
            new_task(TaskRole::Regression, Some(n.regression.clone())),
            new_task(TaskRole::Verification, None),
        ],
        attempts: Vec::new(),
        join: None,
        approval_pending: false,
        fresh: true,
        packets: Vec::new(),
    };
    agg.queue(TaskRole::Implementation, Some(implementation), now);
    agg.queue(TaskRole::Regression, Some(regression), now);
    agg.settle(now, false);
    Ok(agg)
}

impl Runtime {
    /// The number of runs with `active` true.
    /// A run that cannot be read is not counted: nothing of it runs.
    pub fn active_runs(&self, db: &Connection) -> R<u64> {
        let candidates = db
            .prepare(
                "SELECT r.id FROM runs r WHERE r.state IN ('running','pausing','cancelling','applying')
                 OR EXISTS (SELECT 1 FROM run_attempts a WHERE a.run_id=r.id AND a.state IN ('running','stopping'))",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let mut count = 0;
        for id in candidates {
            match rows::load(db, &id) {
                Ok(Some(agg)) => count += u64::from(rows::active(&agg)),
                Ok(None) => {}
                Err(refusal) if refusal.kind == RefusalKind::Damaged => {}
                Err(refusal) => return Err(refusal),
            }
        }
        Ok(count)
    }

    // Reads. They never write.

    pub fn list(&self, store: &mut Store, p: ListParams) -> R<ListResult> {
        known_project(store, &p.project)?;
        let limit = p.limit.unwrap_or(DEFAULT_LIST);
        if !(1..=MAX_LIST).contains(&limit) {
            return Err(invalid("The limit must be between 1 and 500"));
        }
        let current = fingerprint(store, &p.project);
        let db = store.db();
        let ids = db
            .prepare("SELECT id FROM runs WHERE project=?1 ORDER BY created_at DESC, id LIMIT ?2")?
            .query_map(rusqlite::params![p.project, limit], |r| {
                r.get::<_, String>(0)
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut runs = Vec::new();
        let mut problems = Vec::new();
        for id in ids {
            let summary = rows::load(db, &id).and_then(|agg| {
                agg.map(|agg| rows::summary(db, &agg, current.as_deref()))
                    .transpose()
            });
            match summary {
                Ok(Some(summary)) => runs.push(summary),
                Ok(None) => {}
                // One run that cannot be read is named, and the others are listed.
                Err(refusal) if refusal.kind == RefusalKind::Damaged => problems.push(RunProblem {
                    run: id,
                    message: refusal.message,
                }),
                Err(refusal) => return Err(refusal),
            }
        }
        Ok(ListResult { runs, problems })
    }

    pub fn show(&self, store: &mut Store, p: ShowParams) -> R<RunView> {
        known_project(store, &p.project)?;
        let current = fingerprint(store, &p.project);
        let agg = owned(store.db(), &p.project, &p.run)?;
        rows::view(store.db(), &agg, current.as_deref())
    }

    pub fn events(&self, store: &mut Store, p: EventsParams) -> R<EventsResult> {
        known_project(store, &p.project)?;
        let limit = p.limit.unwrap_or(DEFAULT_EVENTS);
        if !(1..=MAX_EVENTS).contains(&limit) {
            return Err(invalid("The limit must be between 1 and 1000"));
        }
        let agg = owned(store.db(), &p.project, &p.run)?;
        let (events, more) = rows::events_after(store.db(), &p.run, p.after, limit)?;
        Ok(EventsResult {
            events,
            last: agg.run.last_seq,
            more,
        })
    }

    pub fn packet(&self, store: &mut Store, p: PacketParams) -> R<PacketResult> {
        known_project(store, &p.project)?;
        let agg = owned(store.db(), &p.project, &p.run)?;
        let role = p.task;
        if role == TaskRole::Verification {
            return Err(invalid("A verification has no context packet"));
        }
        if let Some(id) = p.attempt {
            let row = agg
                .attempt(&id)
                .ok_or_else(|| not_found("Unknown attempt"))?;
            if row.role != role {
                return Err(invalid("The attempt belongs to another task"));
            }
            let packet = rows::packet_of(store.db(), &id)?.ok_or_else(|| internal(()))?;
            return Ok(PacketResult {
                packet,
                attempt: Some(id),
                frozen: true,
            });
        }
        let provider = p
            .provider
            .or_else(|| agg.task(role).assignment.as_ref().map(|a| a.provider))
            .ok_or_else(|| internal(()))?;
        let observations = observed(store.db(), &p.project)?;
        let packet = build_packet(
            &agg.run.base,
            &agg.run.spec,
            &agg.run.proposal,
            role,
            provider,
            &observations,
        )
        .map_err(|e| invalid(e.to_string()))?;
        Ok(PacketResult {
            packet,
            attempt: None,
            frozen: false,
        })
    }

    pub fn artifact(&self, store: &mut Store, p: ArtifactParams) -> R<ArtifactResult> {
        known_project(store, &p.project)?;
        let agg = owned(store.db(), &p.project, &p.run)?;
        if agg.attempt(&p.attempt).is_none() {
            return Err(not_found("Unknown attempt"));
        }
        let row: Option<(String, Vec<u8>)> = store
            .db()
            .query_row(
                "SELECT sha256, bytes FROM run_artifacts WHERE attempt_id=?1 AND path=?2",
                rusqlite::params![p.attempt, p.path],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (sha256, bytes) = row.ok_or_else(|| not_found("Unknown artifact"))?;
        let size = bytes.len();
        let text = String::from_utf8(bytes).map_err(internal)?;
        Ok(ArtifactResult {
            artifact: Artifact {
                path: p.path,
                sha256,
                bytes: size,
            },
            text,
        })
    }

    // Commands.

    pub fn start(&mut self, store: &mut Store, p: StartParams) -> R<RunView> {
        let params = params_digest(&p)?;
        if let Some(view) = replay(store.db(), "run.start", &p.command, &params)? {
            return Ok(view);
        }
        let current = project_state(store, &p.project)?;
        if p.base != current.revision {
            return Err(stale(
                "The project changed since it was loaded. Reload it and review what changed",
            ));
        }
        let observations = observed(store.db(), &p.project)?;
        let at = now();
        let agg = build_new(
            &NewRun {
                project: &p.project,
                current: &current,
                proposal: &p.proposal,
                implementation: &p.implementation,
                regression: &p.regression,
                excluded: &p.excluded,
                budget: p.budget,
                expect: &p.expect,
                hold: p.hold,
                rechecks: None,
            },
            &observations,
            at,
        )?;
        let mut unit = Unit::begin_new(store.db_mut(), agg, at)?;
        unit.flush()?;
        let view = unit.view(Some(&current.fingerprint()))?;
        unit.store_command("run.start", &p.command, &params, &json(&view)?)?;
        let post = unit.commit()?;
        self.after(store, post)?;
        Ok(view)
    }

    /// One accepted command on one run: replay, load, change, settle, store, launch.
    fn command<P: Serialize>(
        &mut self,
        store: &mut Store,
        method: &str,
        ids: (&str, &str, &str),
        params: &P,
        change: impl FnOnce(&mut Unit<'_>, &[Observation]) -> R<()>,
    ) -> R<RunView> {
        let (project, run, command) = ids;
        let digest = params_digest(params)?;
        if let Some(view) = replay(store.db(), method, command, &digest)? {
            return Ok(view);
        }
        known_project(store, project)?;
        if !valid_id(run) {
            return Err(invalid("Invalid run ID"));
        }
        let current = fingerprint(store, project);
        let observations = observed(store.db(), project)?;
        let mut unit = Unit::begin(store.db_mut(), run, now())?;
        if unit.a.run.project != project {
            return Err(not_found("Unknown run"));
        }
        change(&mut unit, &observations)?;
        unit.flush()?;
        let view = unit.view(current.as_deref())?;
        unit.store_command(method, command, &digest, &json(&view)?)?;
        let post = unit.commit()?;
        self.after(store, post)?;
        Ok(view)
    }

    pub fn pause(&mut self, store: &mut Store, p: CommandParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        self.command(store, "run.pause", ids, &p, |u, _| {
            let run = &mut u.a.run;
            if run.hold || !matches!(run.state, RunState::Running | RunState::Blocked) {
                return Err(invalid("The run cannot be paused in its current state"));
            }
            run.hold = true;
            u.a.push(EventBody::RunHold { hold: true });
            Ok(())
        })
    }

    pub fn resume(&mut self, store: &mut Store, p: CommandParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        self.command(store, "run.resume", ids, &p, |u, _| {
            let run = &mut u.a.run;
            if !(run.hold || run.interrupted)
                || is_final(run.state)
                || matches!(run.state, RunState::Applying | RunState::Cancelling)
            {
                return Err(invalid("The run is not paused or interrupted"));
            }
            let held = run.hold;
            run.hold = false;
            run.interrupted = false;
            if held {
                u.a.push(EventBody::RunHold { hold: false });
            }
            Ok(())
        })
    }

    pub fn cancel(&mut self, store: &mut Store, p: CancelParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        let task = p.task;
        self.command(store, "run.cancel", ids, &p, |u, _| {
            let state = u.a.run.state;
            if is_final(state) || state == RunState::Applying {
                return Err(invalid("The run is already finished or being applied"));
            }
            if u.a.run.cancel.is_some() && task.is_none() {
                // Already cancelling: accepted, and nothing is cancelled twice.
                return Ok(());
            }
            match task {
                None => {
                    u.a.run.cancel = Some(Cancel {
                        requested_at: u.now,
                        confirmed_at: None,
                    });
                    u.a.push(EventBody::RunCancelRequested { task: None });
                    for role in [
                        TaskRole::Implementation,
                        TaskRole::Regression,
                        TaskRole::Verification,
                    ] {
                        u.cancel_task(role);
                    }
                }
                Some(role) => {
                    if !matches!(
                        u.task_state(role),
                        TaskState::Ready | TaskState::Pending | TaskState::Running
                    ) {
                        return Err(invalid(
                            "That task cannot be cancelled in its current state",
                        ));
                    }
                    u.a.push(EventBody::RunCancelRequested { task: Some(role) });
                    u.cancel_task(role);
                }
            }
            Ok(())
        })
    }

    pub fn retry(&mut self, store: &mut Store, p: RetryParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        let (role, expect) = (p.task, p.expect.clone());
        self.command(store, "run.retry", ids, &p, |u, observations| {
            let state = u.task_state(role);
            let run_state = u.a.run.state;
            let not_passed = || -> R<bool> {
                Ok(rows::latest_verification(u.conn(), &u.a.run.id)?.is_some_and(|v| !v.passed))
            };
            let allowed = match state {
                TaskState::Failed | TaskState::Lost | TaskState::Cancelled => {
                    matches!(run_state, RunState::Blocked | RunState::Interrupted)
                }
                TaskState::Succeeded if role != TaskRole::Verification => {
                    (run_state == RunState::Blocked && u.a.refused_join().is_some())
                        || (run_state == RunState::Verified && not_passed()?)
                }
                _ => false,
            };
            if !allowed {
                return Err(invalid("That task cannot be retried in its current state"));
            }
            if role == TaskRole::Verification {
                if u.a.accepted_join().is_none() {
                    return Err(invalid(
                        "A verification needs an accepted join to run again",
                    ));
                }
                u.a.run.interrupted = false;
                u.queue(role, None);
                return Ok(());
            }
            let provider =
                u.a.task(role)
                    .assignment
                    .as_ref()
                    .map(|a| a.provider)
                    .ok_or_else(|| internal(()))?;
            let packet = fresh_packet(&u.a, role, provider, observations)?;
            let expect =
                expect.ok_or_else(|| invalid("A worker retry needs the digest of its context"))?;
            check_expect(&packet, &expect)?;
            u.requeue_worker(role, packet);
            Ok(())
        })
    }

    pub fn assign(&mut self, store: &mut Store, p: AssignParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        let (role, to, expect) = (p.task, p.assignment.clone(), p.expect.clone());
        self.command(store, "run.assign", ids, &p, |u, observations| {
            if role == TaskRole::Verification {
                return Err(invalid("Only a worker task can be assigned"));
            }
            model_ok(&to)?;
            let state = u.task_state(role);
            let run_state = u.a.run.state;
            let not_passed =
                rows::latest_verification(u.conn(), &u.a.run.id)?.is_some_and(|v| !v.passed);
            let allowed = match state {
                TaskState::Ready => {
                    !matches!(run_state, RunState::Applying | RunState::Cancelling)
                        && !is_final(run_state)
                }
                TaskState::Failed | TaskState::Lost | TaskState::Cancelled => {
                    matches!(run_state, RunState::Blocked | RunState::Interrupted)
                }
                TaskState::Succeeded => {
                    (run_state == RunState::Blocked && u.a.refused_join().is_some())
                        || (run_state == RunState::Verified && not_passed)
                }
                _ => false,
            };
            if !allowed {
                return Err(invalid("That task cannot be assigned in its current state"));
            }
            let packet = fresh_packet(&u.a, role, to.provider, observations)?;
            check_expect(&packet, &expect)?;
            if state == TaskState::Ready
                && let Some(id) = u.a.task(role).attempt.clone()
            {
                u.cancel_attempt(&id);
            }
            let from =
                u.a.task(role)
                    .assignment
                    .clone()
                    .ok_or_else(|| internal(()))?;
            u.a.task_mut(role).assignment = Some(to.clone());
            u.a.push(EventBody::TaskAssigned {
                task: role,
                from,
                to,
            });
            u.requeue_worker(role, packet);
            Ok(())
        })
    }

    pub fn reject(&mut self, store: &mut Store, p: RejectParams) -> R<RunView> {
        let ids = (p.project.as_str(), p.run.as_str(), p.command.as_str());
        let (reason, command) = (p.reason.clone(), p.command.clone());
        self.command(store, "run.reject", ids, &p, |u, _| {
            if !matches!(
                u.a.run.state,
                RunState::Paused | RunState::Blocked | RunState::Interrupted | RunState::Verified
            ) || u.a.busy()
            {
                return Err(invalid("The run cannot be rejected in its current state"));
            }
            if !(1..=MAX_REASON).contains(&reason.chars().count()) {
                return Err(invalid("The reason must be 1 to 500 characters"));
            }
            if context::ensure_safe(&reason).is_err() {
                return Err(invalid(
                    "The reason looks like it contains a credential or a private address",
                ));
            }
            for role in [
                TaskRole::Implementation,
                TaskRole::Regression,
                TaskRole::Verification,
            ] {
                u.cancel_task(role);
            }
            u.a.run.rejection = Some(Rejection {
                command,
                at: u.now,
                reason: reason.clone(),
            });
            u.a.run.disposition = Some(RunState::Rejected);
            u.a.push(EventBody::RunRejected { reason });
            Ok(())
        })
    }

    pub fn recheck(&mut self, store: &mut Store, p: RecheckParams) -> R<RunView> {
        let params = params_digest(&p)?;
        if let Some(view) = replay(store.db(), "run.recheck", &p.command, &params)? {
            return Ok(view);
        }
        known_project(store, &p.project)?;
        if !valid_id(&p.run) {
            return Err(invalid("Invalid run ID"));
        }
        let current = project_state(store, &p.project)?;
        let observations = observed(store.db(), &p.project)?;
        let at = now();
        let mut unit = Unit::begin(store.db_mut(), &p.run, at)?;
        if unit.a.run.project != p.project {
            return Err(not_found("Unknown run"));
        }
        let run = &unit.a.run;
        if !matches!(
            run.state,
            RunState::Paused | RunState::Blocked | RunState::Interrupted | RunState::Verified
        ) || unit.a.busy()
        {
            return Err(invalid("The run cannot be rechecked in its current state"));
        }
        if p.base != current.revision {
            return Err(stale(
                "The project changed since it was loaded. Reload it and review what changed",
            ));
        }
        let fingerprint = current.fingerprint();
        if fingerprint == run.base_fingerprint {
            return Err(invalid(
                "The meaning of the project has not changed since this run was dispatched",
            ));
        }
        let assignment = |role| {
            unit.a
                .task(role)
                .assignment
                .clone()
                .ok_or_else(|| internal(()))
        };
        let successor = build_new(
            &NewRun {
                project: &p.project,
                current: &current,
                proposal: &run.proposal.clone(),
                implementation: &assignment(TaskRole::Implementation)?,
                regression: &assignment(TaskRole::Regression)?,
                excluded: &run.spec.excluded.clone(),
                budget: run.spec.budget,
                expect: &p.expect,
                hold: p.hold,
                rechecks: Some(run.id.clone()),
            },
            &observations,
            at,
        )?;
        for role in [
            TaskRole::Implementation,
            TaskRole::Regression,
            TaskRole::Verification,
        ] {
            unit.cancel_task(role);
        }
        unit.a.run.superseded_by = Some(successor.run.id.clone());
        unit.a.run.disposition = Some(RunState::Superseded);
        unit.a.push(EventBody::RunSuperseded {
            by: successor.run.id.clone(),
        });
        unit.extra.push(successor);
        unit.flush()?;
        let view = rows::view(&unit.tx, &unit.extra[0], Some(&fingerprint))?;
        unit.store_command("run.recheck", &p.command, &params, &json(&view)?)?;
        let post = unit.commit()?;
        self.after(store, post)?;
        Ok(view)
    }

    pub fn approve(&mut self, store: &mut Store, p: CommandParams) -> R<ApproveResult> {
        let params = params_digest(&p)?;
        if let Some(result) = replay(store.db(), "run.approve", &p.command, &params)? {
            return Ok(result);
        }
        known_project(store, &p.project)?;
        let agg = owned(store.db(), &p.project, &p.run)?;
        if agg.run.disposition == Some(RunState::Approved) {
            let text: String = store.db().query_row(
                "SELECT result FROM run_approvals WHERE run_id=?1 AND state='applied'",
                [&p.run],
                |r| r.get(0),
            )?;
            return unjson(&text);
        }
        if agg.run.state != RunState::Verified {
            return Err(invalid("Only a verified run can be approved"));
        }
        if !rows::latest_verification(store.db(), &p.run)?.is_some_and(|v| v.passed) {
            return Err(invalid("The verification of this run did not pass"));
        }
        // Step 1: the project's meaning is still the one the run started from.
        let current = project_state(store, &p.project)?;
        if current.fingerprint() != agg.run.base_fingerprint {
            return Err(stale(
                "The meaning of the project changed after this run was dispatched. Recheck the run",
            ));
        }
        // Step 2.
        let after =
            edit::approve(&current, &agg.run.proposal).map_err(|e| invalid(e.to_string()))?;
        if current.revision.checked_add(1) != Some(after.revision) {
            return Err(internal(()));
        }
        let at = now();
        let history = History {
            id: format!("{APPROVAL_PREFIX}{}", p.run),
            summary: format!(
                "Apply run {}: set {} to {}.",
                p.run, agg.run.proposal.field, agg.run.proposal.value
            ),
            via: "run".to_owned(),
            at,
            before: current,
            after,
        };
        // Step 3.
        {
            let mut unit = Unit::begin(store.db_mut(), &p.run, at)?;
            unit.tx.execute(
                "INSERT INTO run_approvals (run_id, change_id, command, requested_at, history, state)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'pending')",
                rusqlite::params![p.run, history.id, p.command, rows::sql(at), json(&history)?],
            )?;
            unit.a.approval_pending = true;
            unit.a.push(EventBody::RunApproving {
                change: history.id.clone(),
            });
            unit.flush()?;
            unit.commit()?;
        }
        // Step 4. A refused commit is taken back completely before it is
        // answered: the file and the journal are as they were, and the approval
        // is deleted, so that nothing applies it later.
        if let Err(error) = store.commit(&history) {
            if store.withdraw(&p.project, Some(&history.id)).is_err() {
                // The change may still land when the store is next opened. The
                // approval stays pending, so the run and the project agree then.
                return Err(Refusal::from(error));
            }
            let mut unit = Unit::begin(store.db_mut(), &p.run, now())?;
            unit.tx.execute(
                "DELETE FROM run_approvals WHERE run_id=?1 AND state='pending'",
                [&p.run],
            )?;
            unit.a.approval_pending = false;
            unit.flush()?;
            unit.commit()?;
            return Err(Refusal::from(error));
        }
        // Step 5.
        finish_approval(store, &p.run, &p.command, &params, &history)
    }

    // The scheduler.

    /// After a transaction is durable: tell stopping processes, forget finished
    /// attempts and start whatever may start.
    pub(super) fn after(&mut self, store: &mut Store, post: Post) -> R<()> {
        for id in &post.signals {
            if let Some(sender) = self.live.get(id) {
                let _ = sender.send(true);
            }
        }
        for run in std::iter::once(&post.run).chain(&post.extra) {
            self.prune(store.db(), run)?;
        }
        for run in std::iter::once(&post.run).chain(&post.extra) {
            self.drive(store, run)?;
        }
        Ok(())
    }

    fn prune(&mut self, db: &Connection, run: &str) -> R<()> {
        let done = db
            .prepare(
                "SELECT id FROM run_attempts WHERE run_id=?1
                 AND state IN ('succeeded','failed','cancelled','lost')",
            )?
            .query_map([run], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        for id in done {
            self.live.remove(&id);
        }
        Ok(())
    }

    /// Starts queued attempts: a worker batch, or the verification.
    pub(super) fn drive(&mut self, store: &mut Store, run: &str) -> R<()> {
        for _ in 0..4 {
            let Some(a) = rows::load(store.db(), run)? else {
                return Ok(());
            };
            let startable = matches!(a.run.state, RunState::Running | RunState::Blocked)
                && !a.run.hold
                && !a.run.interrupted
                && a.run.disposition.is_none();
            if !startable {
                return Ok(());
            }
            let workers: Vec<String> = a
                .attempts
                .iter()
                .filter(|x| {
                    x.state == AttemptState::Queued
                        && x.role != TaskRole::Verification
                        && !self.live.contains_key(&x.id)
                })
                .map(|x| x.id.clone())
                .collect();
            if !workers.is_empty() {
                return self.launch(store, &a, &workers);
            }
            let verification = a
                .attempts
                .iter()
                .find(|x| x.state == AttemptState::Queued && x.role == TaskRole::Verification);
            let Some(verification) = verification else {
                return Ok(());
            };
            self.verify(store, run, &verification.id.clone())?;
        }
        Ok(())
    }

    fn launch(&mut self, store: &mut Store, a: &Agg, ids: &[String]) -> R<()> {
        let mut batch = Vec::new();
        for id in ids {
            let row = a.attempt(id).ok_or_else(|| internal(()))?;
            let packet = rows::packet_of(store.db(), id)?.ok_or_else(|| internal(()))?;
            let (sender, receiver) = watch::channel(false);
            self.live.insert(id.clone(), sender);
            batch.push(LaunchRequest {
                attempt: id.clone(),
                provider: row.provider.ok_or_else(|| internal(()))?,
                model: row.model.clone(),
                packet,
                workdir: self.root.join("runs").join(&a.run.id).join(id),
                cancel: receiver,
            });
        }
        self.launcher.launch(batch, self.events.clone());
        Ok(())
    }

    /// The verification task: the host evaluates the joined candidate itself.
    fn verify(&mut self, store: &mut Store, run: &str, attempt: &str) -> R<()> {
        let mut unit = Unit::begin(store.db_mut(), run, now())?;
        if !unit.begin_verification(attempt)? {
            return Ok(());
        }
        unit.evaluate(attempt)?;
        unit.flush()?;
        unit.commit()?;
        Ok(())
    }
}

/// The packet a new attempt of this task would get now.
fn fresh_packet(
    a: &Agg,
    role: TaskRole,
    provider: Provider,
    observations: &[Observation],
) -> R<Packet> {
    build_packet(
        &a.run.base,
        &a.run.spec,
        &a.run.proposal,
        role,
        provider,
        observations,
    )
    .map_err(|e| invalid(e.to_string()))
}

/// Step 5 of an approval, also run at host start for a pending one.
pub(super) fn finish_approval(
    store: &mut Store,
    run: &str,
    command: &str,
    params: &str,
    history: &History,
) -> R<ApproveResult> {
    let mut unit = Unit::begin(store.db_mut(), run, now())?;
    unit.a.approval_pending = false;
    unit.a.run.disposition = Some(RunState::Approved);
    unit.a.push(EventBody::RunApproved {
        change: history.id.clone(),
        revision: history.after.revision,
    });
    unit.flush()?;
    let result = ApproveResult {
        run: rows::summary(&unit.tx, &unit.a, None)?,
        change: change_of(history),
    };
    let text = json(&result)?;
    unit.tx.execute(
        "UPDATE run_approvals SET state='applied', result=?2 WHERE run_id=?1",
        rusqlite::params![run, text],
    )?;
    unit.store_command("run.approve", command, params, &text)?;
    unit.commit()?;
    Ok(result)
}

/// The digest `run.approve` stores for its command, for the replay at host start.
pub(super) fn approve_digest(project: &str, run: &str, command: &str) -> R<String> {
    params_digest(&CommandParams {
        project: project.to_owned(),
        run: run.to_owned(),
        command: command.to_owned(),
    })
}

impl Unit<'_> {
    /// A new attempt of a worker task: the verification waits again.
    pub fn requeue_worker(&mut self, role: TaskRole, packet: Packet) {
        self.a.run.interrupted = false;
        let verification = TaskRole::Verification;
        if self.task_state(verification) != TaskState::Pending {
            if let Some(id) = self.a.task(verification).attempt.clone()
                && self
                    .a
                    .attempt(&id)
                    .is_some_and(|a| a.state == AttemptState::Queued)
            {
                self.cancel_attempt(&id);
            }
            self.set_task(verification, TaskState::Pending);
        }
        self.queue(role, Some(packet));
    }
}
