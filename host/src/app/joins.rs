//! The projects whose later conversations join by themselves (docs/desktop.md section 5.2): from the
//! first call of a project on, until the person turns it off.
//!
//! The rows say which projects these are and which conversations the person removed. A hook decides
//! without a host, so the host of a window writes the same into `callfile::joins`.
use super::{
    App,
    callfile::{self, CallFile, Joining},
    calls, storage,
    store::Conversation,
};
use crate::{
    api::ApiResult,
    approval::record::next_seq,
    journal::{Journal, Shared, internal, resolve, workspace_id},
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use std::{path::Path, sync::PoisonError};

/// The projects of the menu that join, each with its conversations that were removed.
fn joining(db: &Connection) -> Result<Vec<Joining>> {
    let projects: Vec<String> = db
        .prepare_cached(
            "SELECT p.workspace FROM app_projects p JOIN app_joins j ON j.workspace=p.workspace
             WHERE p.listed=1 AND j.joins=1 ORDER BY p.workspace",
        )?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut left = db.prepare_cached(
        "SELECT agent || '/' || conversation FROM app_left WHERE workspace=?1
         ORDER BY agent, conversation",
    )?;
    projects
        .into_iter()
        .map(|project| {
            let left = left
                .query_map([&project], |row| row.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            Ok(Joining { project, left })
        })
        .collect()
}

/// Brings the file up to the rows. It is written only when it says something else.
fn write(db: &Connection, root: &Path) -> Result<()> {
    let now = joining(db)?;
    let was = callfile::joins(root).map_or_else(Vec::new, |joins| joins.projects);
    if now == was {
        return Ok(());
    }
    callfile::set_joins(root, now)
}

/// After a method that can have changed what the file says. The journal is held meanwhile, so the last
/// one that writes is the one that read last.
pub fn keep(app: &App, journal: &Shared) {
    if app.called_only && journal.is_open() {
        let _ = journal.with(|j| write(j.db(), journal.root()).map_err(internal));
    }
}

/// The same with each look of the host, after something in the store changed.
pub fn look(app: &App, journal: &Shared) {
    if !app.called_only || !journal.is_open() {
        return;
    }
    let mut last = app.joins.lock().unwrap_or_else(PoisonError::into_inner);
    let kept = journal.with(|j| {
        let seq = calls::seq(j.db()).map_err(internal)?;
        if *last != Some(seq) {
            write(j.db(), journal.root()).map_err(internal)?;
        }
        Ok(seq)
    });
    *last = kept.ok();
}

/// Whether the host takes in a conversation that says it joined: the file its hook read can be older
/// than the rows.
pub fn takes(db: &Connection, call: &CallFile) -> Result<bool> {
    let project = workspace_id(&resolve(Path::new(&call.cwd)).root);
    Ok(db
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM app_projects p JOIN app_joins j ON j.workspace=p.workspace
               WHERE p.workspace=?1 AND p.listed=1 AND j.joins=1)
             AND NOT EXISTS(SELECT 1 FROM app_left WHERE agent=?2 AND conversation=?3)",
        )?
        .query_row(params![project, call.agent, call.conversation], |row| {
            row.get(0)
        })?)
}

/// The person removes these conversations. The file says it before their call files go: a hook that
/// runs in between would bring them back.
pub fn leave(j: &mut Journal, root: &Path, conversations: &[Conversation]) -> ApiResult<()> {
    if conversations.is_empty() {
        return Ok(());
    }
    j.transact(|c| {
        let mut insert = c.prepare_cached(
            "INSERT OR REPLACE INTO app_left(agent, conversation, workspace) VALUES (?1, ?2, ?3)",
        )?;
        for of in conversations {
            insert.execute([&of.agent, &of.conversation, &of.workspace])?;
        }
        next_seq(c)
    })
    .map_err(internal)?;
    // Without the file no conversation joins, and a host without a window writes none.
    if callfile::joins(root).is_some() {
        write(j.db(), root).map_err(internal)?;
    }
    Ok(())
}

/// `app.joins`: turns it on or off for a project of the menu. The conversations that joined stay.
pub fn set(j: &mut Journal, project: &str, joins: bool) -> ApiResult<()> {
    let listed: Option<bool> = j
        .db()
        .prepare_cached("SELECT listed FROM app_projects WHERE workspace=?1")
        .and_then(|mut stmt| stmt.query_row([project], |row| row.get(0)).optional())
        .map_err(internal)?;
    if listed != Some(true) {
        return Err(storage::unknown_project());
    }
    j.transact(|c| {
        c.execute(
            "INSERT INTO app_joins(workspace, joins) VALUES (?1, ?2)
             ON CONFLICT(workspace) DO UPDATE SET joins=excluded.joins",
            params![project, joins],
        )?;
        super::store::touch_project(c, project, next_seq(c)?)
    })
    .map_err(internal)
}
