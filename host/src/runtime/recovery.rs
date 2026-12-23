//! `Runtime::open` and the recovery that runs before the host serves a request
//! (docs/runtime.md, section 8). It never calls the launcher.
use super::{
    methods::{Runtime, approve_digest, finish_approval},
    rows::{self, R, now, unjson},
    schema::ensure_schema,
    unit::Unit,
    *,
};
use crate::{domain::History, store::Store};
use anyhow::Result;
use std::{collections::HashMap, fs, path::Path, sync::Arc};

/// Deletes everything under `<root>/runs/`. Work directories hold no evidence.
fn clear_work(root: &Path) -> Result<()> {
    let runs = root.join("runs");
    match fs::read_dir(&runs) {
        Ok(entries) => {
            for entry in entries {
                let path = entry?.path();
                if path.is_dir() && !path.is_symlink() {
                    fs::remove_dir_all(&path)?;
                } else {
                    fs::remove_file(&path)?;
                }
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(&runs)?;
        }
        Err(error) => return Err(error.into()),
    }
    Ok(())
}

impl Runtime {
    /// Opens the ledger on the host's store and recovers it. Returns the runtime
    /// and the receiver of launcher events, which the host applies under its lock.
    pub fn open(
        store: &mut Store,
        root: &Path,
        launcher: Arc<dyn Launcher>,
    ) -> Result<(Self, mpsc::UnboundedReceiver<LaunchEvent>)> {
        ensure_schema(store.db())?;
        clear_work(root)?;
        recover(store).map_err(|refusal| anyhow::anyhow!(refusal.message))?;
        let (events, receiver) = mpsc::unbounded_channel();
        Ok((
            Self {
                root: root.to_path_buf(),
                launcher,
                events,
                live: HashMap::new(),
            },
            receiver,
        ))
    }
}

/// Recovery of the runs that can be read. A run with a row that cannot be read
/// is damaged: it is left exactly as it is, it is never marked interrupted,
/// restarted or applied, and every method that names it answers `damaged`. It
/// does not stop the host, and no other run or project waits for it.
fn recover(store: &mut Store) -> R<()> {
    let at = now();
    let runs = store
        .db()
        .prepare("SELECT id FROM runs WHERE disposition IS NULL ORDER BY created_at, id")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for id in runs {
        let mut unit = match Unit::begin(store.db_mut(), &id, at) {
            Ok(unit) => unit,
            Err(refusal) if refusal.kind == RefusalKind::Damaged => continue,
            Err(refusal) => return Err(refusal),
        };
        unit.recovering = true;
        lose_running(&mut unit)?;
        unit.flush()?;
        unit.commit()?;
    }
    // A pending approval replays its stored change. The store accepts an
    // identical replay, so this is safe whether or not the first commit landed.
    let pending = store
        .db()
        .prepare("SELECT run_id, command, history FROM run_approvals WHERE state='pending'")?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (run, command, text) in pending {
        // An approval that cannot be read, or whose run cannot be read, is never
        // applied. Both stay as they are.
        let Ok(history) = unjson::<History>(&text) else {
            continue;
        };
        let project = match rows::load(store.db(), &run) {
            Ok(Some(agg)) => agg.run.project,
            Ok(None) => return Err(rows::internal(())),
            Err(refusal) if refusal.kind == RefusalKind::Damaged => continue,
            Err(refusal) => return Err(refusal),
        };
        if store.commit(&history).is_ok() {
            let params = approve_digest(&project, &run, &command)?;
            finish_approval(store, &run, &command, &params, &history)?;
        } else if store.withdraw(&project, Some(&history.id)).is_ok() {
            let mut unit = Unit::begin(store.db_mut(), &run, now())?;
            unit.recovering = true;
            unit.tx.execute(
                "DELETE FROM run_approvals WHERE run_id=?1 AND state='pending'",
                [&run],
            )?;
            unit.a.approval_pending = false;
            unit.flush()?;
            unit.commit()?;
        }
        // When the store cannot take its journal back, the approval stays
        // pending and the next start tries again. It is never deleted while its
        // change can still land.
    }
    Ok(())
}

/// Steps 2 and 3 for one run.
fn lose_running(unit: &mut Unit<'_>) -> R<()> {
    let lost: Vec<String> = unit
        .a
        .attempts
        .iter()
        .filter(|a| matches!(a.state, AttemptState::Running | AttemptState::Stopping))
        .map(|a| a.id.clone())
        .collect();
    for id in &lost {
        let row = unit.a.attempt_mut(id).ok_or_else(|| rows::internal(()))?;
        row.state = AttemptState::Lost;
        let (role, pid, started_at) = (row.role, row.pid, row.started_at);
        if unit.a.task(role).attempt.as_deref() == Some(id.as_str()) {
            unit.set_task(role, TaskState::Lost);
        }
        unit.a.push(EventBody::AttemptLost {
            attempt: id.clone(),
            task: role,
            pid,
            started_at,
        });
        if role != TaskRole::Verification {
            unit.observe_failure(id, true)?;
        }
    }
    if unit.a.run.cancel.is_some() {
        // Settling ends it cancelled with `confirmedAt` null.
        return Ok(());
    }
    if !lost.is_empty() {
        unit.a.run.interrupted = true;
        unit.a.push(EventBody::RunInterrupted { lost });
        return Ok(());
    }
    let (state, _) = rows::derive(&unit.a);
    let would_start = matches!(state, RunState::Running | RunState::Blocked)
        && !unit.a.run.hold
        && unit
            .a
            .attempts
            .iter()
            .any(|a| a.state == AttemptState::Queued);
    if would_start {
        unit.a.run.interrupted = true;
        unit.a.push(EventBody::RunInterrupted { lost: Vec::new() });
    }
    Ok(())
}
