//! What an agent is told of an undo in LEMON (docs/desktop.md sections 8.5 and 12.8): the files in
//! which the person took back its changes, because a step it reported as done may not be done any more.
use super::{input::listed, todo::session_of};
use crate::{
    api::ApiResult,
    changes::data::{self, Edit},
    coderun::result,
    journal::internal,
    revert::back::Backs,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
};

/// The files that the sentence names.
const NAMED: usize = 3;

/// The work of one conversation.
pub(super) struct Work {
    pub(super) session: i64,
    workspace: String,
    /// The Run whose copy it works in.
    run: Option<String>,
}

impl Work {
    /// The work of an agent in a copy is over with its session: nobody goes on with it (section 12.10).
    pub(super) fn of(c: &Connection, who: (&str, &str)) -> anyhow::Result<Option<Work>> {
        let Some(session) = session_of(c, who)? else {
            return Ok(None);
        };
        Ok(c.prepare_cached(
            "SELECT workspace, run FROM sessions WHERE id=?1 AND (run IS NULL OR state<>'ended')",
        )?
        .query_row([session], |row| {
            Ok(Work {
                session,
                workspace: row.get(0)?,
                run: row.get(1)?,
            })
        })
        .optional()?)
    }

    /// The number of the newest undo of the project, 0 when there is none. The clock can be set back
    /// between two of them, the numbers only grow (docs/extension.md section 3.1).
    pub(super) fn newest_undo(&self, c: &Connection) -> rusqlite::Result<i64> {
        c.prepare_cached("SELECT coalesce(max(seq), 0) FROM reverts WHERE workspace=?1")?
            .query_row([&self.workspace], |row| row.get(0))
    }

    /// The sentence for the undos after the number `since`, `None` when they took back nothing of this
    /// work.
    pub(super) fn undone(&self, c: &Connection, since: i64, now: i64) -> ApiResult<Option<String>> {
        let files = self.taken_back(c, since)?;
        Ok((!files.is_empty()).then(|| sentence(&files, now)))
    }

    /// The files in which an undo after `since` took back changes of this work that were not given
    /// back, each with the time of its last undo, the newest first.
    fn taken_back(&self, c: &Connection, since: i64) -> ApiResult<Vec<(String, i64)>> {
        let mut own = data::session_edits(c, &self.workspace, self.session).map_err(internal)?;
        own.extend(self.applied(c).map_err(internal)?);
        let backs = Backs::read(c, &self.workspace, &own)?;
        let whole = own
            .iter()
            .filter_map(|edit| backs.of(edit.event).map(|back| (edit, back.event, back.at)));
        let some = some_lines(c, &self.workspace, &own, &backs)?;
        let some = some.iter().map(|made| (made, made.event, made.at));
        let mut files: HashMap<String, (i64, i64)> = HashMap::new();
        for (edit, undo, at) in whole.chain(some).filter(|(_, undo, _)| *undo > since) {
            let last = files
                .entry(data::joined(&edit.tree, &edit.path))
                .or_insert((undo, at));
            *last = (undo, at).max(*last);
        }
        let mut files: Vec<(String, (i64, i64))> = files.into_iter().collect();
        files.sort_by(|a, b| (Reverse(a.1), &a.0).cmp(&(Reverse(b.1), &b.0)));
        Ok(files
            .into_iter()
            .map(|(file, (_, at))| (file, at))
            .collect())
    }

    /// The edits that brought this agent's result into the project's folder. LEMON made them in a
    /// session of its own (docs/extension.md section 14.5).
    fn applied(&self, c: &Connection) -> anyhow::Result<Vec<Edit>> {
        let Some(run) = &self.run else {
            return Ok(Vec::new());
        };
        let row = data::run_row(c, &self.workspace, run)?;
        let Some(row) = row.filter(|row| row.applied.is_some()) else {
            return Ok(Vec::new());
        };
        let agent: Option<(String, Option<String>)> = c
            .prepare_cached(
                "SELECT id, result FROM coderun_agents WHERE run=?1 AND (session=?2 OR id IN
                   (SELECT agent FROM coderun_attempts WHERE run=?1 AND session=?2))",
            )?
            .query_row(params![run, self.session], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        let Some((agent, Some(result))) = agent else {
            return Ok(Vec::new());
        };
        let left_out = result::left_out(c, run)?;
        let result: Value = serde_json::from_str(&result)?;
        let changes = result["changes"].as_array().into_iter().flatten();
        let made: HashSet<&str> = changes
            .filter_map(|change| change["path"].as_str())
            .filter(|path| !left_out.contains(&(agent.clone(), (*path).to_owned())))
            .collect();
        let mut edits = data::run_edits(c, &self.workspace, &row)?;
        edits.retain(|edit| made.contains(edit.path.as_str()));
        Ok(edits)
    }
}

/// What undos wrote that took back only some lines of `own` and left the others in the file. `Backs`
/// names such an undo to whoever has all the changes it is of, so the ones that go without `own`
/// are of it.
fn some_lines(
    c: &Connection,
    workspace: &str,
    own: &[Edit],
    backs: &Backs,
) -> ApiResult<Vec<Edit>> {
    let files: HashSet<(String, String)> = own.iter().map(Edit::key).collect();
    let mut all = data::edits_of(c, workspace, &files).map_err(internal)?;
    all.retain(|edit| !backs.made(edit.event));
    let events: HashSet<i64> = own.iter().map(|edit| edit.event).collect();
    let mut others: Vec<Edit> = all.clone();
    others.retain(|edit| !events.contains(&edit.event));
    backs.with_parts(&mut all);
    backs.with_parts(&mut others);
    let others: HashSet<i64> = others.iter().map(|edit| edit.event).collect();
    all.retain(|edit| {
        backs.made(edit.event) && !others.contains(&edit.event) && backs.of(edit.event).is_none()
    });
    Ok(all)
}

fn sentence(files: &[(String, i64)], now: i64) -> String {
    let name = |(path, _): &(String, i64)| path.replace(char::is_control, " ");
    let named: Vec<String> = files.iter().take(NAMED).map(name).collect();
    let list = match files.len() - named.len() {
        0 => listed(named.iter().map(String::as_str), "and"),
        1 => format!("{} and 1 more file", named.join(", ")),
        more => format!("{} and {more} more files", named.join(", ")),
    };
    let ago = |at: &(String, i64)| ago(now.saturating_sub(at.1));
    let (newest, oldest) = (files.first().map(ago), files.last().map(ago));
    let last = if newest == oldest {
        ""
    } else {
        ", the last of them"
    };
    format!(
        "The person took back your changes in {list}{last} {}: send reopen for a step that is not done any more.",
        newest.unwrap_or_default()
    )
}

fn ago(ms: i64) -> String {
    match ms / 60_000 {
        ..1 => "just now".to_owned(),
        minutes @ 1..60 => format!("{minutes} min ago"),
        minutes @ 60..2880 => format!("{} h ago", minutes / 60),
        minutes => format!("{} days ago", minutes / 1440),
    }
}
