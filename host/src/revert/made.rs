//! Who made the files of an applied Run (docs/extension.md section 13.5). LEMON itself wrote them
//! to the main folder, in a session of its own; the person asks about the agents that made them in
//! their worktrees, and the branch the folder was on when they came to it.
use crate::{
    api::ApiResult,
    changes::data::{self, RunRow, internal},
    coderun::result,
    journal::Journal,
    steps::store::reason_of,
};
use rusqlite::{OptionalExtension, params};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

/// An agent that changed a file of a Run, and the step it did it in when LEMON knows one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Made {
    pub actor: String,
    pub step: Option<String>,
}

/// The characters of a step's text a row shows.
const STEP: usize = 120;

impl Journal {
    /// The agents whose change of each file is in the result of a Run, in the order of their letters,
    /// by the path in the merged tree.
    pub(crate) fn made_by(
        &self,
        workspace: &str,
        run: &RunRow,
    ) -> ApiResult<HashMap<String, Vec<Made>>> {
        let c = self.db();
        let mut stmt = c
            .prepare(
                "SELECT id, tool, session, result FROM coderun_agents WHERE run=?1 ORDER BY letter",
            )
            .map_err(internal)?;
        let agents: Vec<(String, String, Option<i64>, Option<String>)> = stmt
            .query_map([&run.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .map_err(internal)?
            .collect::<rusqlite::Result<_>>()
            .map_err(internal)?;
        let left_out = result::left_out(c, &run.id).map_err(internal)?;
        let mut out: HashMap<String, Vec<Made>> = HashMap::new();
        for (id, tool, session, result) in agents {
            // Every session the agent had, the newest last: a retry can start another.
            let mut sessions: Vec<i64> = c
                .prepare_cached(
                    "SELECT DISTINCT session FROM coderun_attempts
                     WHERE run=?1 AND agent=?2 AND session IS NOT NULL ORDER BY session",
                )
                .map_err(internal)?
                .query_map(params![run.id, id], |r| r.get(0))
                .map_err(internal)?
                .collect::<rusqlite::Result<_>>()
                .map_err(internal)?;
            if let Some(session) = session.filter(|s| !sessions.contains(s)) {
                sessions.push(session);
            }
            let mut steps: HashMap<String, String> = HashMap::new();
            for session in sessions {
                for edit in data::session_edits(c, workspace, session).map_err(internal)? {
                    if let Some(step) = self.step_text(session, edit.event)? {
                        steps.insert(edit.path, step);
                    }
                }
            }
            let result: Value = result
                .and_then(|t| serde_json::from_str(&t).ok())
                .unwrap_or(Value::Null);
            for change in result["changes"].as_array().into_iter().flatten() {
                let Some(path) = change["path"].as_str() else {
                    continue;
                };
                if left_out.contains(&(id.clone(), path.to_owned())) {
                    continue;
                }
                let made = Made {
                    actor: tool.clone(),
                    step: steps.get(path).cloned(),
                };
                let of = out.entry(path.to_owned()).or_default();
                if !of.contains(&made) {
                    of.push(made);
                }
            }
        }
        Ok(out)
    }

    /// The words of the step that is the reason of an edit, else of the first step of work that
    /// lists it.
    fn step_text(&self, session: i64, event: i64) -> ApiResult<Option<String>> {
        let c = self.db();
        let text: Option<String> = match reason_of(c, event).map_err(internal)? {
            Some(id) => c
                .query_row("SELECT text FROM steps WHERE id=?1", [id], |r| r.get(0))
                .optional()
                .map_err(internal)?,
            None => c
                .prepare_cached(
                    "SELECT text FROM steps s WHERE session=?1 AND kind NOT IN ('verify', 'done')
                       AND EXISTS(SELECT 1 FROM json_each(s.events) e WHERE e.value=?2)
                     ORDER BY at, id LIMIT 1",
                )
                .map_err(internal)?
                .query_row(params![session, event], |r| r.get(0))
                .optional()
                .map_err(internal)?,
        };
        Ok(text.map(|t| {
            let one = t.split_whitespace().collect::<Vec<_>>().join(" ");
            crate::steps::classify::cut(&one, STEP)
        }))
    }

    /// The branch the main folder was on when the Run started, which it still was when the Run was
    /// applied: an apply needs the folder as it was. `None` for a detached HEAD.
    pub(crate) fn run_branch(&self, run: &str) -> ApiResult<Option<String>> {
        let base: Option<String> = self
            .db()
            .query_row("SELECT base FROM coderuns WHERE id=?1", [run], |r| r.get(0))
            .optional()
            .map_err(internal)?;
        Ok(base
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["branch"].as_str().map(str::to_owned)))
    }
}

/// `Claude Code, Codex`: the names of the agents, each once.
pub fn names(made: &[Made]) -> String {
    let mut out: Vec<String> = Vec::new();
    for m in made {
        let name = super::plan::who_is(&m.actor, "");
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out.join(", ")
}
