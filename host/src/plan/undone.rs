//! What an undo in LEMON does to the plan (docs/desktop.md section 8.3): the steps whose work it took
//! back are to do again. And what their agents are told of it (sections 8.5 and 12.8): the files in which
//! the person took back their changes, and those steps.
use super::{
    edit::some_of,
    input::listed,
    model::{Plan, Step, StepState},
    store,
    todo::session_of,
};
use crate::{
    api::ApiResult,
    app::{events::task::Tasks, model::call_id},
    changes::data::{self, Edit},
    coded,
    coderun::{self, result},
    journal::{Kept, internal},
    revert::back::Backs,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
};

/// An undo whose rows were just stored (docs/extension.md section 13.5).
pub(crate) struct Undo<'a> {
    pub(crate) workspace: &'a str,
    /// Its `revert` event.
    pub(crate) event: i64,
    /// The files it wrote, each with its tree and path.
    pub(crate) files: HashSet<(String, String)>,
    /// The first moment it took back, when the person went back to a moment.
    pub(crate) since: Option<i64>,
    pub(crate) at: i64,
}

/// Sets the steps back whose work the undo took back, in the transaction that stores the undo. Returns
/// what its answer says of the plan, `None` when nothing of the plan was to change. The files are taken
/// back whatever becomes of the plan: one that cannot be read or written stays as it was, and the
/// answer says so.
pub(crate) fn follow(c: &Connection, undo: &Undo<'_>) -> rusqlite::Result<Option<Value>> {
    c.run("SAVEPOINT plan", [])?;
    let done = store::set_back(c, undo.workspace, undo.at, |plan| steps_of(c, undo, plan))
        .and_then(|done| Ok(done.map(serde_json::to_value).transpose()?));
    let done = match done {
        Ok(done) => done,
        Err(error) => {
            c.run("ROLLBACK TO plan", [])?;
            eprintln!("LEMON host: the plan did not follow an undo: {error:#}");
            let said = "The plan could not be changed. Its steps are as they were.";
            Some(json!({ "problem": coded!("revert.planFailed", json!({}), said) }))
        }
    };
    c.run("RELEASE plan", [])?;
    Ok(done)
}

/// The steps of the plan that an undo sets back when they are finished: those whose edits it took
/// back, and after going back to a moment every one that was finished since.
fn steps_of(c: &Connection, undo: &Undo<'_>, plan: &Plan) -> anyhow::Result<HashSet<String>> {
    let is_since = |step: &&Step| {
        let ended = undo.since.zip(step.ended);
        ended.is_some_and(|(since, ended)| ended >= since)
    };
    let late = plan.steps.iter().filter(is_since);
    let mut steps: HashSet<String> = late.map(|step| step.id.clone()).collect();
    let all = data::edits_of(c, undo.workspace, &undo.files)?;
    let backs = Backs::read(c, undo.workspace, &all)?;
    let mut whose = Whose {
        c,
        workspace: undo.workspace,
        tasks: Tasks::new(c),
        runs: HashMap::new(),
    };
    let is_taken = |edit: &&Edit| {
        let back = backs.of(edit.event);
        back.is_some_and(|back| back.event == undo.event)
    };
    for edit in all.iter().filter(is_taken) {
        steps.extend(whose.steps(edit)?);
    }
    // One that left lines of what it was asked for in a file took no edit back whole. It is told to
    // whoever has the edits it is of.
    let of_undo = |own: &HashSet<i64>| {
        let made = some_lines(&all, own, &backs);
        made.iter().any(|made| made.via == Some(undo.event))
    };
    if of_undo(&all.iter().map(|edit| edit.event).collect()) {
        let mut own: HashMap<String, HashSet<i64>> = HashMap::new();
        for edit in all.iter().filter(|edit| !backs.made(edit.event)) {
            for step in whose.steps(edit)? {
                own.entry(step).or_default().insert(edit.event);
            }
        }
        steps.extend(
            own.into_iter()
                .filter(|(_, own)| of_undo(own))
                .map(|of| of.0),
        );
    }
    Ok(steps)
}

/// Whose work an edit was, for the edits of one undo.
struct Whose<'a> {
    c: &'a Connection,
    workspace: &'a str,
    tasks: Tasks<'a>,
    /// Of each Run the steps in which its agents changed a path.
    runs: HashMap<String, HashMap<String, HashSet<String>>>,
}

impl Whose<'_> {
    /// The step its conversation worked on when it made the edit, as the events of the app name it
    /// (section 12.5). LEMON brings the result of a Run into the folder, and that belongs to the step
    /// of the Run: when its agents took several, a file belongs to those in which they changed it.
    fn steps(&mut self, edit: &Edit) -> anyhow::Result<HashSet<String>> {
        let step = self.tasks.of(edit.session, edit.episode, edit.at)?.step;
        let who = self.tasks.who(edit.session)?;
        let (None, None, Some(run)) = (&step, &who.conversation, &who.run) else {
            return Ok(step.into_iter().collect());
        };
        if !self.runs.contains_key(run) {
            let of = self.of_run(run)?;
            self.runs.insert(run.clone(), of);
        }
        Ok(self.runs[run].get(&edit.path).cloned().unwrap_or_default())
    }

    fn of_run(&mut self, run: &str) -> anyhow::Result<HashMap<String, HashSet<String>>> {
        let left_out = result::left_out(self.c, run)?;
        let mut sessions = self.c.prepare_cached(
            "SELECT DISTINCT agent, session FROM coderun_attempts
             WHERE run=?1 AND session IS NOT NULL",
        )?;
        let mut steps: HashMap<String, HashSet<String>> = HashMap::new();
        for run in coderun::line(self.c, run)? {
            let sessions = sessions
                .query_map([run], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, i64)>>>()?;
            for (agent, session) in sessions {
                for edit in data::session_edits(self.c, self.workspace, session)? {
                    let step = self.tasks.of(session, edit.episode, edit.at)?.step;
                    if !left_out.contains(&(agent.clone(), edit.path.clone())) {
                        steps.entry(edit.path).or_default().extend(step);
                    }
                }
            }
        }
        Ok(steps)
    }
}

/// The files that the sentence names.
const NAMED: usize = 3;

/// The work of one conversation.
pub(super) struct Work {
    pub(super) session: i64,
    /// Its name among the owners of a step.
    conversation: String,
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
                conversation: call_id(who.0, who.1),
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
        let steps = self.set_back(c, since).map_err(internal)?;
        Ok(sentence(&files, &steps, now))
    }

    /// The steps of this conversation that an undo after `since` set back, each with the time of the
    /// last one, in the order of the plan. One that was reported as done since is not to do again.
    fn set_back(&self, c: &Connection, since: i64) -> anyhow::Result<Vec<(String, i64)>> {
        let undos = c
            .prepare_cached(
                "SELECT at, result FROM reverts WHERE workspace=?1 AND seq>?2 ORDER BY seq",
            )?
            .query_map(params![self.workspace, since], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?
            .collect::<rusqlite::Result<Vec<(i64, String)>>>()?;
        // By plan and step.
        let mut times: HashMap<(String, String), i64> = HashMap::new();
        for (at, result) in undos {
            let result: Value = serde_json::from_str(&result)?;
            let plan = &result["plan"];
            for step in plan["steps"].as_array().into_iter().flatten() {
                if let (Some(plan), Some(step)) = (plan["id"].as_str(), step.as_str()) {
                    times.insert((plan.to_owned(), step.to_owned()), at);
                }
            }
        }
        if times.is_empty() {
            return Ok(Vec::new());
        }
        let Some(plan) = store::current(c, &self.workspace)? else {
            return Ok(Vec::new());
        };
        let is_open = |step: &Step| matches!(step.state, StepState::Todo | StepState::Doing);
        let is_own = |step: &Step| step.owners.contains(&self.conversation);
        let steps = plan.steps.into_iter().filter(|s| is_open(s) && is_own(s));
        Ok(steps
            .filter_map(|step| {
                let at = times.remove(&(plan.id.clone(), step.id.clone()))?;
                Some((step.id, at))
            })
            .collect())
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
        let files = own.iter().map(Edit::key).collect();
        let all = data::edits_of(c, &self.workspace, &files).map_err(internal)?;
        let events = own.iter().map(|edit| edit.event).collect();
        let some = some_lines(&all, &events, &backs);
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

/// What undos wrote that took back only some lines of `own` and left the others in the file, of `all`
/// edits of these files. `Backs` names such an undo to whoever has all the changes it is of, so the
/// ones that go without `own` are of it.
fn some_lines(all: &[Edit], own: &HashSet<i64>, backs: &Backs) -> Vec<Edit> {
    let mut all = all.to_vec();
    all.retain(|edit| !backs.made(edit.event));
    let mut others = all.clone();
    others.retain(|edit| !own.contains(&edit.event));
    backs.with_parts(&mut all);
    backs.with_parts(&mut others);
    let others: HashSet<i64> = others.iter().map(|edit| edit.event).collect();
    all.retain(|edit| {
        backs.made(edit.event) && !others.contains(&edit.event) && backs.of(edit.event).is_none()
    });
    all
}

/// What is told of the `files` that were taken back and of the `steps` that were set back, `None`
/// when there are neither.
fn sentence(files: &[(String, i64)], steps: &[(String, i64)], now: i64) -> Option<String> {
    let names = some_of(steps.iter().map(|(id, _)| id.as_str()));
    let set_back = match steps.len() {
        0 => None,
        1 => Some(format!("LEMON set the step {names} back to do again.")),
        _ => Some(format!("LEMON set the steps {names} back to do again.")),
    };
    if files.is_empty() {
        // None of the files was its own, but the step was finished after the moment the person went
        // back to.
        let last = steps.iter().map(|(_, at)| *at).max()?;
        return Some(format!(
            "The person took back changes in the project {}, and {}",
            ago(now.saturating_sub(last)),
            set_back?
        ));
    }
    let taken = taken(files, now);
    Some(match set_back {
        Some(set_back) => format!("{taken}, and {set_back}"),
        None => format!("{taken}: send reopen for a step that is not done any more."),
    })
}

/// Which files were taken back, and when.
fn taken(files: &[(String, i64)], now: i64) -> String {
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
        "The person took back your changes in {list}{last} {}",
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
