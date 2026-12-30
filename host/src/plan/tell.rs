//! What the plan tools say to an agent (docs/desktop.md section 8.5): one line for what was stored,
//! and the plan as compact text. The MCP server and `lemonade plan` say the same.
use super::{
    edit::some_of,
    input::listed,
    model::{Feature, Origin, Plan, PlanState, Step, StepState},
    percent,
    words::key,
};
use serde_json::Value;
use std::{collections::BTreeMap, fmt::Write};

/// The most characters of a whole plan, and of one feature that was asked for.
const MOST: usize = 6000;
const MOST_OF_ONE: usize = 20_000;
/// Changes that an answer names one by one.
const NAMED: usize = 6;

/// The answer of a `set_plan` with `ask` whose plan changed while it waited (section 8.2).
pub const CHANGED: &str = "The plan changed before the person answered. Read it with get_plan and go on with it. \
                           Ask again only when something of your own in it still needs the person's word.";

/// The person's word on a proposed plan (section 7.5), which the call that waits for it hears, or the
/// next one when that call had ended. A model that only says that it will begin leaves the person with a
/// plan nobody works on.
pub const STARTED: &str = "The person started the plan. Go on with it in this turn.";

/// The same for a person who asks for changes: `message` has their words.
pub fn send_again(message: &str) -> String {
    format!("{message} Send the changed plan with set_plan and ask.")
}

/// What an agent can do with a plan that has only dropped steps (section 8.3).
const EMPTY: &str = "The plan has no step left. Send add for new steps, or set_plan with replace for a \
                     new plan.";

/// The answer of `set_plan` for the plan `sent`.
pub fn stored(plan: &Plan, sent: &Value) -> String {
    let steps = plan.steps.len();
    let features = plan.features.len();
    let begun = members(&sent["features"]).flat_map(|feature| members(&feature["steps"]));
    format!(
        "Stored the plan \"{}\": {features} feature{}, {steps} step{}. {}{}",
        plan.title,
        plural(features),
        plural(steps),
        at(plan, None),
        not_finished(begun.filter_map(|step| not_begun(step, "id")).collect())
    )
}

fn members(list: &Value) -> impl Iterator<Item = &Value> {
    list.as_array().into_iter().flatten()
}

/// The ID (`name`) of a step that was sent with a finished task and has not begun.
fn not_begun<'a>(step: &'a Value, name: &str) -> Option<&'a str> {
    let todo = step["state"].as_str().is_none_or(|state| state == "todo");
    let finished = members(&step["tasks"]).any(|task| task["done"] == true);
    step[name]
        .as_str()
        .filter(|_| todo && finished)
        .map(str::trim)
}

/// Only a step that has begun has finished tasks (section 8.1).
fn not_finished(steps: Vec<&str>) -> String {
    let why = match steps.len() {
        0 => return String::new(),
        1 => "this step has",
        _ => "these steps have",
    };
    format!(
        " Finished tasks of {} are stored as not finished: {why} not begun.",
        some_of(steps.into_iter())
    )
}

/// The tasks of a step count, and the share only of one that has none (section 8.4).
fn not_counted(plan: &Plan, changes: &[Value]) -> String {
    let mut steps: Vec<&str> = Vec::new();
    for change in changes.iter().filter(|c| c["share"].is_number()) {
        let id = change["step"].as_str().unwrap_or("").trim();
        let step = plan.steps.iter().find(|s| s.id == id);
        if step.is_some_and(|s| !s.tasks.is_empty()) && !steps.contains(&id) {
            steps.push(id);
        }
    }
    let tasks = match steps.len() {
        0 => return String::new(),
        1 => "its tasks do",
        _ => "their tasks do",
    };
    format!(
        " The share of {} does not count: {tasks}.",
        some_of(steps.into_iter())
    )
}

/// What a conversation forgets to finish stays in progress on the map for good. So the answer names
/// what it has in progress beside this report once another step is done, which may have been the check
/// of them all, and a step whose last task was reported.
fn still_open(plan: &Plan, changes: &[Value], me: &str) -> String {
    let has = |op: &str| changes.iter().any(|change| change["op"] == op);
    let is_whole = |step: &Step| !step.tasks.is_empty() && step.tasks.iter().all(|task| task.done);
    let is_named = |step: &Step| {
        let id = |change: &Value| change["step"].as_str().map(str::trim) == Some(&step.id);
        changes.iter().any(id)
    };
    let forgotten = |step: &&Step| match (has("done"), has("start")) {
        (true, _) => is_whole(step) || !is_named(step),
        // It said itself what comes next.
        (false, true) => false,
        (false, false) => is_whole(step) && is_named(step) && has("task_done"),
    };
    // A step that another conversation took over since is that one's to finish. Somebody who only
    // renamed or moved it did not take it over.
    let is_mine = |step: &&Step| {
        let owns = |by: &str| step.owners.iter().any(|one| one == by);
        let last = step.by.conversation.as_deref();
        owns(me) && last.is_none_or(|by| by == me || !owns(by))
    };
    let names: Vec<String> = plan
        .steps
        .iter()
        .filter(|step| step.state == StepState::Doing)
        .filter(is_mine)
        .filter(forgotten)
        .map(|step| match is_whole(step) {
            true => format!("{} (all its tasks are done)", step.id),
            false => step.id.clone(),
        })
        .collect();
    if names.is_empty() {
        return String::new();
    }
    format!(
        " Still in progress: {}. Send done for what works and was checked.",
        some_of(names.iter().map(String::as_str))
    )
}

/// The answer of `report_progress` to the conversation `me` for the changes that were sent.
pub fn reported(plan: &Plan, before: u32, changes: &Value, me: &str) -> String {
    let changes = changes.as_array().map_or(&[][..], Vec::as_slice);
    let what = if changes.len() > NAMED {
        format!("{} changes", changes.len())
    } else {
        let names: Vec<String> = changes
            .iter()
            .map(|c| {
                let word = |field: &str| c[field].as_str().unwrap_or("").trim().to_owned();
                format!("{} {}", word("op"), word("step"))
            })
            .collect();
        names.join(", ")
    };
    let sent = changes.iter().flat_map(|change| {
        let parts = members(&change["into"]).map(|part| (part, "id"));
        std::iter::once((change, "step")).chain(parts)
    });
    let sent = sent.filter_map(|(step, name)| not_begun(step, name));
    format!(
        "Stored: {what}. {}{}{}{}",
        at(plan, Some(before)),
        not_finished(sent.collect()),
        not_counted(plan, changes),
        still_open(plan, changes, me)
    )
}

fn plural(count: usize) -> &'static str {
    if count == 1 { "" } else { "s" }
}

fn at(plan: &Plan, before: Option<u32>) -> String {
    if percent::is_empty(plan) {
        return EMPTY.to_owned();
    }
    let value = plan.percent.value;
    match (plan.state, before) {
        (PlanState::Done, _) => format!("The plan is done, {value}%."),
        (_, Some(before)) if before > value => {
            format!("The plan is at {value}%, it was at {before}%.")
        }
        _ => format!("The plan is at {value}%."),
    }
}

/// The answer of `get_plan` to the conversation `me`: the plan, or one `feature` of it. A plan that
/// is too long for one answer says what is left out and how to ask for it. `names` has what other
/// computers are called, by their `ref` (docs/inside.md section 9.3).
pub fn shown(
    plan: Option<&Plan>,
    me: &str,
    feature: Option<&str>,
    names: &BTreeMap<String, String>,
) -> Result<String, String> {
    let Some(plan) = plan else {
        return Ok("The project has no plan yet. Make one with set_plan.".to_owned());
    };
    if plan.from == Origin::Todo {
        return Ok(
            "The project has no plan yet, LEMON shows the to-do list in its place. Make a plan \
             with set_plan."
                .to_owned(),
        );
    }
    let (features, most): (Vec<&Feature>, usize) = match feature {
        None => (plan.features.iter().collect(), MOST),
        Some(name) => match plan.features.iter().find(|f| key(&f.name) == key(name)) {
            Some(found) => (vec![found], MOST_OF_ONE),
            None => {
                return Err(format!(
                    "The plan has no feature \"{name}\". Its features are {}.",
                    listed(plan.features.iter().map(|f| f.name.as_str()), "and")
                ));
            }
        },
    };
    let one = feature.is_some();
    Ok(Page {
        plan,
        me,
        names,
        features,
        one,
    }
    .text(most))
}

/// The plan as compact text of at most `limit` characters, for a conversation that is called while
/// the project has a plan (section 5.4). It ends at a step and says how many are left out.
pub fn text(plan: &Plan, limit: usize) -> String {
    let page = Page {
        plan,
        me: "",
        names: &BTreeMap::new(),
        features: plan.features.iter().collect(),
        one: false,
    };
    page.text(limit)
}

/// What `Page::shortened` leaves out of the steps it has.
const NO_TASKS: &str = "the tasks of steps not begun";

struct Page<'a> {
    plan: &'a Plan,
    me: &'a str,
    names: &'a BTreeMap<String, String>,
    features: Vec<&'a Feature>,
    /// Whether one feature was asked for.
    one: bool,
}

impl Page<'_> {
    /// The steps that count, in their order.
    fn steps<'a>(&'a self, feature: &'a Feature) -> impl Iterator<Item = &'a Step> {
        let steps = self.plan.steps.iter();
        steps.filter(|s| s.feature == feature.id && s.state != StepState::Dropped)
    }

    fn text(&self, limit: usize) -> String {
        let mut whole = self.head();
        for feature in &self.features {
            let lines = self.steps(feature).map(|step| self.step(step, true));
            self.section(&mut whole, feature, &lines.collect::<Vec<_>>());
        }
        if length(&whole) <= limit {
            whole
        } else {
            self.shortened(limit)
        }
    }

    /// The line of the plan itself.
    fn head(&self) -> String {
        let plan = self.plan;
        let count = |state| plan.steps.iter().filter(|s| s.state == state).count();
        let dropped = count(StepState::Dropped);
        let state = match plan.state {
            PlanState::Proposed => "proposed, not started yet",
            PlanState::Active => "active",
            PlanState::Done => "done",
            PlanState::Replaced => "replaced",
        };
        if percent::is_empty(plan) {
            return format!(
                "Plan \"{}\" ({state}): {dropped} step{} dropped. {EMPTY}\n",
                plan.title,
                plural(dropped)
            );
        }
        let mut text = format!(
            "Plan \"{}\" ({state}): {}%, {} of {} steps done{}.",
            plan.title,
            plan.percent.value,
            count(StepState::Done),
            plan.steps.len() - dropped,
            if dropped > 0 {
                format!(", {dropped} dropped")
            } else {
                String::new()
            }
        );
        if let Some(was) = &plan.percent.was {
            let _ = write!(text, " It was at {}%", was.value);
            if !was.reason.is_empty() {
                let _ = write!(text, ": {}", was.reason);
            }
            if !text.ends_with(['.', '!', '?']) {
                text.push('.');
            }
        }
        text.push_str(" A step is: ID [size] state: name.\n");
        text
    }

    /// A feature with the lines of its steps, as many as there are.
    fn section(&self, text: &mut String, feature: &Feature, lines: &[String]) {
        let count = self.steps(feature).count();
        let done = self
            .steps(feature)
            .filter(|s| s.state == StepState::Done)
            .count();
        let _ = write!(
            text,
            "\n{}: {}%, {done} of {count}",
            feature.name, feature.percent
        );
        if !feature.after.is_empty() {
            let names = feature.after.iter().filter_map(|id| {
                let found = self.plan.features.iter().find(|f| f.id == *id);
                found.map(|f| f.name.as_str())
            });
            let _ = write!(text, ", after {}", listed(names, "and"));
        }
        if lines.len() < count {
            let _ = write!(text, ", {} not shown", count - lines.len());
        }
        for line in lines {
            let _ = write!(text, "\n  {line}");
        }
    }

    /// One line for a step, `whole` with its tasks when it has not begun.
    fn step(&self, step: &Step, whole: bool) -> String {
        let mut line = format!("{} [{}] ", step.id, step.size);
        line.push_str(match step.state {
            StepState::Todo => "todo",
            StepState::Doing => "doing",
            StepState::Done => "done",
            StepState::Dropped => "dropped",
        });
        if step.state == StepState::Todo && step.undone.is_some() {
            line.push_str(", undone by the person");
        }
        if step.state == StepState::Doing {
            let owners: Vec<String> = step.owners.iter().map(|o| self.who(o)).collect();
            let _ = write!(
                line,
                " by {}",
                listed(owners.iter().map(String::as_str), "and")
            );
        }
        if step.state != StepState::Done && !step.after.is_empty() {
            let _ = write!(line, ", after {}", step.after.join(", "));
        }
        let _ = write!(line, ": {}", step.name);
        if let Some(now) = &step.now {
            let _ = write!(line, " (now: {now})");
        }
        let open: Vec<&str> = step
            .tasks
            .iter()
            .filter(|t| !t.done)
            .map(|t| t.name.as_str())
            .collect();
        if !open.is_empty() && (whole || step.state == StepState::Doing) {
            let _ = write!(line, ". Open tasks: {}", open.join("; "));
        }
        line
    }

    fn who(&self, conversation: &str) -> String {
        if conversation == self.me {
            return "you".to_owned();
        }
        let (conversation, computer) = match conversation.split_once('@') {
            Some((conversation, computer)) => (conversation, Some(computer)),
            None => (conversation, None),
        };
        let on = match computer.map(|computer| self.names.get(computer)) {
            None => String::new(),
            Some(Some(name)) => format!(" on {name}"),
            Some(None) => " on another computer".to_owned(),
        };
        // The start of an ID tells two conversations apart.
        let (agent, id) = conversation.split_once('/').unwrap_or(("", conversation));
        format!("{agent}/{}{on}", id.chars().take(8).collect::<String>())
    }

    /// The text without the steps it has no room for. Of the steps come first those in progress,
    /// then those that can begin, then the others that are open, then the finished ones. The
    /// features are all there with their numbers when that takes no more than half of the text,
    /// else those that have a step in it.
    fn shortened(&self, limit: usize) -> String {
        let done = |id: &String| {
            let found = self.plan.steps.iter().find(|s| s.id == *id);
            found.is_none_or(|s| s.state == StepState::Done)
        };
        let mut steps: Vec<(u8, usize, &Step)> = Vec::new();
        let mut names = Vec::new();
        for (i, feature) in self.features.iter().enumerate() {
            let mut name = String::new();
            self.section(&mut name, feature, &[]);
            names.push(length(&name));
            steps.extend(self.steps(feature).map(|step| match step.state {
                StepState::Doing => (0, i, step),
                StepState::Todo if step.after.iter().all(done) => (1, i, step),
                StepState::Todo => (2, i, step),
                _ => (3, i, step),
            }));
        }
        steps.sort_by_key(|(rank, ..)| *rank);
        let note = |left: usize, tasks: bool| {
            let how = if self.one {
                "`lemonade plan get` with --json prints all of it."
            } else {
                "get_plan with the name of a feature shows all of its steps and tasks."
            };
            let steps = format!("{left} step{}", plural(left));
            let missing = match (left, tasks) {
                (0, false) => return String::new(),
                (0, true) => NO_TASKS.to_owned(),
                (_, false) => steps,
                (_, true) => format!("{steps} and {NO_TASKS}"),
            };
            format!("\n\nNot shown: {missing}. {how}")
        };
        let head = self.head();
        let mut room = limit.saturating_sub(length(&head) + length(&note(steps.len(), true)));
        let every = names.iter().sum::<usize>();
        let mut shown: Vec<Option<Vec<&Step>>> = vec![None; names.len()];
        if every <= room / 2 {
            shown.fill(Some(Vec::new()));
            room -= every;
        }
        let mut left = steps.len();
        for (_, i, step) in steps {
            let name = if shown[i].is_some() { 0 } else { names[i] };
            let needed = name + length(&self.step(step, false)) + 3;
            if needed > room {
                break;
            }
            room -= needed;
            left -= 1;
            shown[i].get_or_insert_default().push(step);
        }
        let mut text = head;
        let mut tasks = false;
        for (feature, shown) in self.features.iter().zip(shown) {
            if let Some(shown) = shown {
                tasks |= shown
                    .iter()
                    .any(|s| self.step(s, true) != self.step(s, false));
                let steps = self
                    .steps(feature)
                    .filter(|s| shown.iter().any(|o| o.id == s.id));
                let lines: Vec<String> = steps.map(|step| self.step(step, false)).collect();
                self.section(&mut text, feature, &lines);
            }
        }
        text + &note(left, tasks)
    }
}

fn length(text: &str) -> usize {
    text.chars().count()
}
