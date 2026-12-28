//! The task an event belongs to (docs/desktop.md sections 8 and 12.5): the step of the plan its
//! conversation worked on at that moment, and the instruction it follows.
//!
//! A plan holds only what is so now. So the steps a conversation worked on are kept with their times
//! in `app_steps`, a row for each change, and an event asks for the row of its moment.
use crate::{
    app::store,
    changes::data::Edit,
    coderun,
    hook::words,
    journal::title_line,
    plan::{self, Plan},
    steps::{
        PlanItem,
        plan::{self as items, PlanStep},
    },
};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    rc::Rc,
};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Task {
    /// The step of the plan that was in force then.
    pub step: Option<String>,
    /// The `id` of the event of the kind `prompt`.
    pub prompt: Option<i64>,
}

/// The task of what a session did at `at` in `episode`: an edit, a check, a request.
pub fn of(c: &Connection, session: i64, episode: Option<i64>, at: i64) -> Result<Task> {
    Tasks::new(c).of(session, episode, at)
}

/// Whose work a session is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Who {
    pub workspace: String,
    /// Its conversation in the window, `None` for the person's work, git's and LEMON's.
    pub conversation: Option<String>,
    pub run: Option<String>,
    /// The first instruction of its Run: its task, as the first of its agents got it.
    pub first: Option<i64>,
}

/// The rule for the task of an event, for many events of one moment: what was read once is not read
/// again.
pub struct Tasks<'a> {
    c: &'a Connection,
    sessions: HashMap<i64, Rc<Who>>,
    prompts: HashMap<i64, Option<i64>>,
    /// Of each conversation the step it was asked for last, with the time it began and ended.
    steps: HashMap<String, (i64, i64, Option<String>)>,
}

impl<'a> Tasks<'a> {
    pub fn new(c: &'a Connection) -> Self {
        Self {
            c,
            sessions: HashMap::new(),
            prompts: HashMap::new(),
            steps: HashMap::new(),
        }
    }

    pub fn who(&mut self, session: i64) -> Result<Rc<Who>> {
        if let Some(known) = self.sessions.get(&session) {
            return Ok(Rc::clone(known));
        }
        let (workspace, run): (String, Option<String>) = self
            .c
            .prepare_cached("SELECT workspace, run FROM sessions WHERE id=?1")?
            .query_row([session], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let who = Rc::new(Who {
            workspace,
            conversation: store::conversation_of(self.c, session)?.map(|of| of.id()),
            first: match &run {
                Some(run) => first_of_run(self.c, run)?,
                None => None,
            },
            run,
        });
        self.sessions.insert(session, Rc::clone(&who));
        Ok(who)
    }

    /// All agents of one Run follow its first instruction, and so does what LEMON does with their
    /// work. The person's own edits and commits belong to no task.
    pub fn of(&mut self, session: i64, episode: Option<i64>, at: i64) -> Result<Task> {
        let who = self.who(session)?;
        match (&who.conversation, &who.run) {
            (None, None) => Ok(Task::default()),
            (None, Some(run)) => of_run(self.c, &who.workspace, run, at),
            (Some(conversation), run) => Ok(Task {
                step: self.step(&who.workspace, conversation, at)?,
                prompt: if run.is_some() {
                    who.first
                } else {
                    self.instruction(episode)?
                },
            }),
        }
    }

    /// The step a conversation worked on at `at`.
    fn step(&mut self, workspace: &str, conversation: &str, at: i64) -> Result<Option<String>> {
        if let Some((from, until, step)) = self.steps.get(conversation)
            && (*from..*until).contains(&at)
        {
            return Ok(step.clone());
        }
        let since: Option<Since> = self
            .c
            .prepare_cached(
                "SELECT at, step FROM app_steps WHERE workspace=?1 AND conversation=?2 AND at<=?3
                 ORDER BY at DESC, id DESC LIMIT 1",
            )?
            .query_row(params![workspace, conversation, at], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        let until: Option<i64> = self
            .c
            .prepare_cached(
                "SELECT min(at) FROM app_steps WHERE workspace=?1 AND conversation=?2 AND at>?3",
            )?
            .query_row(params![workspace, conversation, at], |row| row.get(0))?;
        let (from, step) = since.unwrap_or((i64::MIN, None));
        self.steps.insert(
            conversation.to_owned(),
            (from, until.unwrap_or(i64::MAX), step.clone()),
        );
        Ok(step)
    }

    /// The prompt that began an episode.
    pub fn instruction(&mut self, episode: Option<i64>) -> Result<Option<i64>> {
        let Some(episode) = episode else {
            return Ok(None);
        };
        if let Some(known) = self.prompts.get(&episode) {
            return Ok(*known);
        }
        let prompt: Option<Option<i64>> = self
            .c
            .prepare_cached("SELECT instruction FROM episodes WHERE id=?1")?
            .query_row([episode], |row| row.get(0))
            .optional()?;
        self.prompts.insert(episode, prompt.flatten());
        Ok(prompt.flatten())
    }
}

/// The task of what LEMON itself does in a Run, and of its result: the step its agents worked on, or
/// the whole work, its first instruction, when that was more than one (section 12.5).
pub fn of_run(c: &Connection, workspace: &str, run: &str, at: i64) -> Result<Task> {
    let mut steps = steps_of_run(c, workspace, run, at)?;
    Ok(Task {
        step: if steps.len() == 1 { steps.pop() } else { None },
        prompt: first_of_run(c, run)?,
    })
}

/// The step at which a request of a Run waits: the one its agents worked on last.
pub fn waits_at(c: &Connection, workspace: &str, run: &str, at: i64) -> Result<Option<String>> {
    Ok(steps_of_run(c, workspace, run, at)?.into_iter().next())
}

/// The steps the agents of a Run worked on until `at`, each once, the last one first. A result that
/// was checked again is still that of the Run in which they worked (section 12.8).
fn steps_of_run(c: &Connection, workspace: &str, run: &str, at: i64) -> Result<Vec<String>> {
    let mut worked = c.prepare_cached(
        "SELECT t.step FROM sessions s INDEXED BY sessions_run
         JOIN app_steps t ON t.workspace=?1
           AND t.conversation=s.actor||'/'||coalesce(s.agent_session, ?4||s.id)
         WHERE s.run=?2 AND t.at<=?3 AND t.step IS NOT NULL
         GROUP BY t.step ORDER BY max(t.at) DESC, max(t.id) DESC",
    )?;
    let mut steps: Vec<String> = Vec::new();
    for run in coderun::line(c, run)? {
        let of = params![workspace, run, at, store::UNNAMED];
        for step in worked.query_map(of, |row| row.get(0))? {
            let step = step?;
            if !steps.contains(&step) {
                steps.push(step);
            }
        }
    }
    Ok(steps)
}

/// The instruction the work of a Run began with, also when a check on a newer folder made it anew.
pub fn first_of_run(c: &Connection, run: &str) -> Result<Option<i64>> {
    let mut first = c.prepare_cached(
        "SELECT min(p.instruction) FROM sessions s INDEXED BY sessions_run
         JOIN episodes p ON p.session=s.id WHERE s.run=?1",
    )?;
    let mut all: Vec<i64> = Vec::new();
    for run in coderun::line(c, run)? {
        all.extend(first.query_row([run], |row| row.get::<_, Option<i64>>(0))?);
    }
    Ok(all.into_iter().min())
}

/// The instructions the agents of a Run got, and those of the Runs whose work it goes on with.
pub fn instructions_of_run(c: &Connection, run: &str) -> Result<Vec<i64>> {
    let mut of = c.prepare_cached(
        "SELECT p.instruction FROM sessions s INDEXED BY sessions_run
         JOIN episodes p ON p.session=s.id WHERE s.run=?1 AND p.instruction IS NOT NULL",
    )?;
    let mut all = Vec::new();
    for run in coderun::line(c, &coderun::newest(c, run)?)? {
        for instruction in of.query_map([run], |row| row.get(0))? {
            all.push(instruction?);
        }
    }
    Ok(all)
}

/// One turn of an agent of a Run.
struct Turn {
    agent: String,
    conversation: String,
    state: String,
    ended: Option<i64>,
    /// The words of the person that began it. `None` where LEMON told the agent what to do: the task,
    /// a merge, or that it goes on where another attempt failed.
    words: Option<i64>,
    /// The agent has not begun with those words in time (section 12.10).
    is_unsure: bool,
}

/// The turns of the agents of a Run in their order. They tell for each instruction of the person how
/// far its work is, whoever does it (section 8.7).
pub struct Turns {
    /// The instruction the Run began with, which each of its agents got.
    first: Option<i64>,
    turns: Vec<Turn>,
    /// What one attempt or agent left was done by another one.
    has_result: bool,
}

/// How far the work at one instruction is.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Work {
    /// The conversations that worked at it, each once. None at a message that did not arrive.
    pub conversations: Vec<String>,
    /// When it was cut: the last turn of one of its agents was stopped, an error ended it, or its
    /// conversation ended in it. `None` while one of them goes on.
    pub cut: Option<i64>,
}

impl Turns {
    pub fn of(c: &Connection, run: &str) -> Result<Self> {
        let newest = coderun::newest(c, run)?;
        // A message that did not arrive began no turn, though an episode is there for it.
        let mut of = c.prepare_cached(
            "SELECT * FROM (
               SELECT coalesce((SELECT t.agent FROM coderun_attempts t
                                WHERE t.run=s.run AND t.session=s.id LIMIT 1), 'session-'||s.id),
                 s.actor||'/'||coalesce(s.agent_session, ?2||s.id), p.state, p.ended,
                 CASE WHEN json_extract(e.detail, '$.by') IS NOT 'lemon'
                   AND e.id<>(SELECT min(id) FROM events WHERE session=s.id AND kind='prompt')
                 THEN e.id END AS words,
                 json_extract(e.summary_code, '$.args.start') IS 1 AS unsure,
                 json_extract(e.summary_code, '$.code') IS 'summary.prompt.notDelivered' AS lost,
                 p.id AS place
               FROM sessions s INDEXED BY sessions_run JOIN episodes p ON p.session=s.id
               LEFT JOIN events e ON e.id=p.instruction
               WHERE s.run=?1)
             WHERE words IS NULL OR NOT lost ORDER BY place",
        )?;
        let mut turns = Vec::new();
        for run in coderun::line(c, &newest)?.iter().rev() {
            for turn in of.query_map(params![run, store::UNNAMED], |row| {
                let words: Option<i64> = row.get(4)?;
                Ok(Turn {
                    agent: row.get(0)?,
                    conversation: row.get(1)?,
                    state: row.get(2)?,
                    ended: row.get(3)?,
                    words,
                    is_unsure: words.is_some() && row.get(5)?,
                })
            })? {
                turns.push(turn?);
            }
        }
        let has_result = c
            .prepare_cached(
                "SELECT state IN ('verified', 'applying', 'approved') FROM coderuns WHERE id=?1",
            )?
            .query_row([&newest], |row| row.get(0))
            .optional()?;
        Ok(Self {
            first: first_of_run(c, &newest)?,
            turns,
            has_result: has_result.unwrap_or(false),
        })
    }

    /// The work at one instruction: an agent goes on with the last words it got, and so does a later
    /// attempt of it. With words that it has not begun with it is still at those before them.
    pub fn at(&self, instruction: i64) -> Work {
        let mut given: HashMap<&str, Option<i64>> = HashMap::new();
        let mut conversations: Vec<String> = Vec::new();
        let mut last = BTreeMap::new();
        for turn in &self.turns {
            let before = given.entry(&turn.agent).or_insert(self.first);
            let at = turn.words.or(*before);
            if !turn.is_unsure {
                *before = at;
            }
            if at != Some(instruction) {
                continue;
            }
            if !conversations.contains(&turn.conversation) {
                conversations.push(turn.conversation.clone());
            }
            last.insert(turn.agent.as_str(), turn);
        }
        Work {
            conversations,
            cut: self.cut_in(&last),
        }
    }

    /// When the whole work was cut, by the last turn of each agent. Words that an agent has not begun
    /// with change nothing of how it stands.
    pub fn cut(&self) -> Option<i64> {
        let begun = self.turns.iter().filter(|turn| !turn.is_unsure);
        self.cut_in(&begun.map(|turn| (turn.agent.as_str(), turn)).collect())
    }

    fn cut_in(&self, last: &BTreeMap<&str, &Turn>) -> Option<i64> {
        // The result that stands is the one from before them.
        if let Some(turn) = last.values().find(|turn| turn.is_unsure) {
            return turn.ended;
        }
        if self.has_result || last.values().any(|turn| turn.state == "running") {
            return None;
        }
        let cut = last.values().filter(|turn| turn.state == "interrupted");
        cut.filter_map(|turn| turn.ended).max()
    }
}

// ------------------------------------------------------------------------------ the tracks

/// The track of the person's own edits and commits.
pub const OWN: &str = "own";

/// Whether `name` is the name of a track, as `trackKeyOf` in ui/pro/timeline/calc/events.ts gives it.
pub fn is_track(name: &str) -> bool {
    match name.split_once(':') {
        None => name == OWN,
        Some(("prompt", event)) => event.parse::<i64>().is_ok(),
        Some(("step" | "call", of)) => !of.is_empty() && of.len() <= 1000,
        Some(_) => false,
    }
}

/// The names of the tracks edits stand on, by the plan that is current now (section 12.5): the rule of
/// `trackKeyOf` in ui/pro/timeline/calc/events.ts.
pub struct Tracks<'a> {
    tasks: Tasks<'a>,
    /// The steps the plan has, by their `id`, with their names. Work on another one stands under its
    /// instruction.
    steps: HashMap<String, String>,
}

impl<'a> Tracks<'a> {
    pub fn new(c: &'a Connection, workspace: &str) -> Result<Self> {
        let plan = plan::store::current(c, workspace)?;
        Ok(Self {
            tasks: Tasks::new(c),
            steps: plan
                .into_iter()
                .flat_map(|plan| plan.steps)
                .map(|step| (step.id, step.name))
                .collect(),
        })
    }

    /// What the window calls a track: the name of its step or the first line of its instruction.
    /// `None` for one that has no name of its own.
    pub fn title(&self, name: &str) -> Result<Option<String>> {
        let line = |text: &str| {
            let line = title_line(text.trim_start().trim_start_matches('#').trim_start());
            (!line.is_empty()).then_some(line)
        };
        Ok(match name.split_once(':') {
            Some(("step", id)) => self.steps.get(id).and_then(|name| line(name)),
            Some(("prompt", event)) => {
                let asked: Option<(String, String)> = self
                    .tasks
                    .c
                    .prepare_cached("SELECT detail, actor FROM events WHERE id=?1")?
                    .query_row([event], |row| Ok((row.get(0)?, row.get(1)?)))
                    .optional()?;
                asked.and_then(|(detail, actor)| {
                    let detail: Value = serde_json::from_str(&detail).ok()?;
                    line(words::beside(detail["text"].as_str()?, &actor)?)
                })
            }
            _ => None,
        })
    }

    /// The track of an edit, `None` for one of a conversation that is not in the window.
    pub fn of(&mut self, edit: &Edit) -> Result<Option<String>> {
        let task = self.tasks.of(edit.session, edit.episode, edit.at)?;
        if let Some(name) = self.named(task) {
            return Ok(Some(name));
        }
        if let Some(call) = &self.tasks.who(edit.session)?.conversation {
            return Ok(Some(format!("call:{call}")));
        }
        Ok((edit.actor == "person").then(|| OWN.to_owned()))
    }

    /// The track the result of a Run stands on that was applied at `at`. One whose agents got no
    /// instruction and worked on no step is the person's, who applied it.
    pub fn of_run(&self, workspace: &str, run: &str, at: i64) -> Result<String> {
        let task = of_run(self.tasks.c, workspace, run, at)?;
        Ok(self.named(task).unwrap_or_else(|| OWN.to_owned()))
    }

    fn named(&self, task: Task) -> Option<String> {
        match task {
            Task { step: Some(id), .. } if self.steps.contains_key(&id) => {
                Some(format!("step:{id}"))
            }
            Task { prompt, .. } => prompt.map(|event| format!("prompt:{event}")),
        }
    }
}

/// The task of an undo that was asked for by a track or a Run: the changes it took back stand there.
/// `None` for any other target, and for the track of a conversation or of the person.
pub fn undone(c: &Connection, workspace: &str, target: &Value) -> Result<Option<Task>> {
    if let Some(run) = target["run"].as_str() {
        let applied: Option<Option<i64>> = c
            .prepare_cached("SELECT json_extract(applied, '$.at') FROM coderuns WHERE id=?1")?
            .query_row([run], |row| row.get(0))
            .optional()?;
        return match applied.flatten() {
            Some(at) => of_run(c, workspace, run, at).map(Some),
            None => Ok(None),
        };
    }
    let track = target["scope"]["task"].as_str();
    Ok(match track.and_then(|name| name.split_once(':')) {
        Some(("step", id)) => Some(Task {
            step: Some(id.to_owned()),
            prompt: None,
        }),
        Some(("prompt", event)) => event.parse().ok().map(|event| Task {
            step: None,
            prompt: Some(event),
        }),
        _ => None,
    })
}

// ------------------------------------------------------------------------------ the times

/// The step of a conversation from this moment on.
type Since = (i64, Option<String>);

/// Follows the plan of a project after something of it changed, and answers for which conversations
/// the step is another one, each with the moment from which on.
pub(super) fn follow(c: &Connection, workspace: &str) -> Result<Vec<(String, i64)>> {
    let updated: Option<i64> = c
        .prepare_cached("SELECT max(updated) FROM plans WHERE workspace=?1")?
        .query_row([workspace], |row| row.get(0))?;
    match updated {
        Some(at) => reported(c, workspace, at),
        None => listed(c, workspace),
    }
}

/// After a change of a reported plan at `at`.
fn reported(c: &Connection, workspace: &str, at: i64) -> Result<Vec<(String, i64)>> {
    let known: bool = c
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM app_steps WHERE workspace=?1)")?
        .query_row([workspace], |row| row.get(0))?;
    let mut changed = Vec::new();
    if !known {
        changed = from_plans(c, workspace)?;
    }
    let mut conversations: BTreeSet<String> = c
        .prepare_cached(
            "SELECT DISTINCT o.value FROM plans p JOIN plan_steps s ON s.plan=p.id AND s.state='doing',
               json_each(s.owners) o
             WHERE p.workspace=?1 AND p.state IN ('proposed', 'active')",
        )?
        .query_map([workspace], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    // The last row of each conversation says what it worked on until now.
    let mut before: BTreeMap<String, Since> = BTreeMap::new();
    let mut stmt = c.prepare_cached(
        "SELECT conversation, at, step FROM app_steps WHERE workspace=?1
         ORDER BY conversation, at, id",
    )?;
    let mut rows = stmt.query([workspace])?;
    while let Some(row) = rows.next()? {
        before.insert(row.get(0)?, (row.get(1)?, row.get(2)?));
    }
    conversations.extend(
        before
            .iter()
            .filter(|(_, (_, step))| step.is_some())
            .map(|(conversation, _)| conversation.clone()),
    );
    for conversation in conversations {
        let step = plan::store::step_of(c, workspace, &conversation)?;
        let (since, was) = before.remove(&conversation).unwrap_or((i64::MIN, None));
        if step == was {
            continue;
        }
        let at = at.max(since);
        add(c, workspace, &conversation, &(at, step))?;
        changed.push((conversation, at));
    }
    Ok(changed)
}

/// The history of plans that were stored before anybody kept one: what the times of their steps say.
fn from_plans(c: &Connection, workspace: &str) -> Result<Vec<(String, i64)>> {
    let mut stmt = c.prepare_cached(
        "SELECT o.value, s.id, s.started, s.ended FROM plans p JOIN plan_steps s ON s.plan=p.id,
           json_each(s.owners) o
         WHERE p.workspace=?1 AND s.started IS NOT NULL ORDER BY o.value, s.started, s.place",
    )?;
    let worked = stmt
        .query_map([workspace], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })?
        .collect::<rusqlite::Result<Vec<(String, String, i64, Option<i64>)>>>()?;
    let mut changed = Vec::new();
    for of in worked.chunk_by(|a, b| a.0 == b.0) {
        let conversation = &of[0].0;
        let mut moments: BTreeSet<i64> = of.iter().map(|(_, _, started, _)| *started).collect();
        moments.extend(of.iter().filter_map(|(.., ended)| *ended));
        let mut was = None;
        for at in moments {
            let step = of
                .iter()
                .rev()
                .find(|(_, _, started, ended)| *started <= at && ended.is_none_or(|end| end > at))
                .map(|(_, step, ..)| step.clone());
            if step != was {
                add(c, workspace, conversation, &(at, step.clone()))?;
                was = step;
            }
        }
        changed.push((conversation.clone(), of[0].2));
    }
    Ok(changed)
}

/// After a change of the to-do lists, which stand for a plan while nobody reported one (section 8.7).
/// The list that is the plan now gives its steps to the conversation that keeps it. Its history is
/// told by the engine's steps, and an item is known by its words: its ID is its place in the list as
/// it is now. A list that is no plan any more names no step, for its IDs are those of the other one.
fn listed(c: &Connection, workspace: &str) -> Result<Vec<(String, i64)>> {
    let now = match plan::store::current(c, workspace)? {
        Some(list) => history(c, &list)?,
        None => None,
    };
    let known: BTreeSet<String> = c
        .prepare_cached("SELECT DISTINCT conversation FROM app_steps WHERE workspace=?1")?
        .query_map([workspace], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut changed = Vec::new();
    for other in known {
        if now.as_ref().is_none_or(|(of, _)| *of != other)
            && let Some(from) = replace(c, workspace, &other, &[])?
        {
            changed.push((other, from));
        }
    }
    if let Some((conversation, history)) = now
        && let Some(from) = replace(c, workspace, &conversation, &history)?
    {
        changed.push((conversation, from));
    }
    Ok(changed)
}

/// The conversation of a to-do list and the items its agent worked on, one after the other. What it did
/// for the list before, which was finished, belongs to none of them.
fn history(c: &Connection, list: &Plan) -> Result<Option<(String, Vec<Since>)>> {
    let session = list.id.strip_prefix("todo-").and_then(|id| id.parse().ok());
    let owner = list
        .steps
        .first()
        .and_then(|step| step.by.conversation.clone());
    let Some((session, conversation)) = session.zip(owner) else {
        return Ok(None);
    };
    let told = items::kept(c, session)?;
    let now = items::compute(&told);
    let step = |id, kind: &str, items| PlanStep {
        id,
        at: id,
        kind: kind.to_owned(),
        items,
    };
    let mut stood = Vec::new();
    let mut history: Vec<Since> = Vec::new();
    for told in told {
        let over = |item: &PlanItem| item.status == "completed" && !told.items.contains(item);
        if told.kind == "plan" && stood.iter().all(over) {
            history.clear();
        }
        stood = items::compute(&[step(0, "plan", stood), step(1, &told.kind, told.items)]);
        let doing = stood
            .iter()
            .position(|item| matches!(item.status, "in_progress" | "blocked"))
            .and_then(|place| items::place_in(&stood, place, &now))
            .and_then(|place| list.steps.get(place))
            .map(|step| step.id.clone());
        let was = history.last().and_then(|(_, step)| step.clone());
        if was != doing {
            history.push((told.at, doing));
        }
    }
    Ok(Some((conversation, history)))
}

fn add(c: &Connection, workspace: &str, conversation: &str, (at, step): &Since) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO app_steps(workspace, conversation, at, step) VALUES (?1, ?2, ?3, ?4)",
    )?
    .execute(params![workspace, conversation, at, step])?;
    Ok(())
}

/// Stores the history of a conversation. Answers from when on it is another one than before.
fn replace(
    c: &Connection,
    workspace: &str,
    conversation: &str,
    history: &[Since],
) -> Result<Option<i64>> {
    let stored = c
        .prepare_cached(
            "SELECT at, step FROM app_steps WHERE workspace=?1 AND conversation=?2 ORDER BY at, id",
        )?
        .query_map([workspace, conversation], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<rusqlite::Result<Vec<Since>>>()?;
    let same = stored
        .iter()
        .zip(history)
        .take_while(|(a, b)| a == b)
        .count();
    let from = [stored.get(same), history.get(same)]
        .into_iter()
        .flatten()
        .map(|(at, _)| *at)
        .min();
    if from.is_some() {
        c.prepare_cached("DELETE FROM app_steps WHERE workspace=?1 AND conversation=?2")?
            .execute([workspace, conversation])?;
        for since in history {
            add(c, workspace, conversation, since)?;
        }
    }
    Ok(from)
}
