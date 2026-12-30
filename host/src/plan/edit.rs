//! What a plan or a change means for the plan as it is (docs/desktop.md sections 8.2 to 8.4). All of
//! it happens in memory: `store` keeps the plan when every change of a report was accepted.
use super::{
    input::{Begun, Change, Deed, FEATURES, Given, GivenStep, STEPS, cut, listed, place},
    model::{
        Feature, Percent, Plan, PlanState, Reason, ReasonKind, Source, SourceKind, Step, StepState,
        Task,
    },
    percent,
    words::key,
};
use std::collections::{HashMap, HashSet};

type Told<T> = Result<T, String>;

/// Who reports, `<agent>/<conversation>`, and when.
#[derive(Debug, Clone, Copy)]
pub struct By<'a> {
    pub conversation: &'a str,
    pub at: i64,
}

impl By<'_> {
    fn claim(&self) -> Source {
        Source {
            kind: SourceKind::Claim,
            conversation: Some(self.conversation.to_owned()),
            at: self.at,
        }
    }

    fn reason(&self, kind: ReasonKind, text: &str) -> Option<Reason> {
        Some(Reason {
            kind,
            text: text.to_owned(),
            at: self.at,
            conversation: self.conversation.to_owned(),
        })
    }
}

/// The features and steps of a plan that was sent. A feature that the plan before had by the same
/// name keeps its ID, so that the map keeps its place when a plan is sent changed.
pub fn made(given: &Given, before: &[Feature], by: &By<'_>) -> Told<(Vec<Feature>, Vec<Step>)> {
    let mut features: Vec<Feature> = Vec::new();
    for (i, feature) in given.features.iter().enumerate() {
        let same = |f: &&Feature| key(&f.name) == key(&feature.name);
        if let Some(other) = features.iter().position(|f| same(&f)) {
            return Err(format!(
                "Feature {} (\"{}\"): feature {} has this name already. Give each feature a name of \
                 its own.",
                i + 1,
                feature.name,
                other + 1
            ));
        }
        let id = match before.iter().find(same) {
            Some(known) => known.id.clone(),
            None => free_id(before.iter().chain(&features)),
        };
        features.push(Feature {
            id,
            name: feature.name.clone(),
            after: Vec::new(),
            order: 0,
            percent: 0,
        });
    }
    for (i, feature) in given.features.iter().enumerate() {
        let mut after = Vec::new();
        for name in &feature.after {
            let Some(found) = features.iter().find(|f| key(&f.name) == key(name)) else {
                return Err(format!(
                    "Feature {} (\"{}\"): there is no feature \"{}\" to come after. The features are \
                     {}.",
                    i + 1,
                    feature.name,
                    cut(name),
                    some_of(features.iter().map(|f| f.name.as_str())),
                ));
            };
            after.push(found.id.clone());
        }
        features[i].after = after;
    }
    if let Some(circle) = circle(features.iter().map(|f| (f.id.as_str(), &f.after[..]))) {
        let name = |id: &&str| {
            let found = features.iter().find(|f| f.id == **id);
            found.map_or("", |f| f.name.as_str())
        };
        return Err(format!(
            "The features wait for each other in a circle: {}. Take one of them out of an after.",
            chain(&circle.iter().map(name).collect::<Vec<_>>())
        ));
    }

    let mut places: HashMap<&str, (usize, usize)> = HashMap::new();
    let mut steps = Vec::new();
    for (f, feature) in given.features.iter().enumerate() {
        for (s, step) in feature.steps.iter().enumerate() {
            if let Some((s0, f0)) = places.insert(&step.id, (s + 1, f + 1)) {
                return Err(format!(
                    "Step {} of feature {} ({}): step {s0} of feature {f0} has this ID already. \
                     Give each step an ID of its own.",
                    s + 1,
                    f + 1,
                    step.id
                ));
            }
            steps.push(new_step(step, &features[f].id, by, None));
        }
    }
    for step in &steps {
        if let Some(unknown) = step
            .after
            .iter()
            .find(|id| !places.contains_key(id.as_str()))
        {
            let (s, f) = places[step.id.as_str()];
            return Err(format!(
                "Step {s} of feature {f} ({}): there is no step \"{}\" to come after. {}",
                step.id,
                cut(unknown),
                known_steps(&steps, unknown)
            ));
        }
    }
    if let Some(circle) = circle(steps.iter().map(|s| (s.id.as_str(), &s.after[..]))) {
        return Err(format!(
            "The steps wait for each other in a circle: {}. Take one of them out of an after.",
            chain(&circle)
        ));
    }
    Ok((features, steps))
}

fn new_step(given: &GivenStep, feature: &str, by: &By<'_>, reason: Option<Reason>) -> Step {
    let state = match given.state {
        Begun::No => StepState::Todo,
        Begun::Doing => StepState::Doing,
        Begun::Done => StepState::Done,
    };
    let (begun, finished) = (state != StepState::Todo, state == StepState::Done);
    Step {
        id: given.id.clone(),
        feature: feature.to_owned(),
        name: given.name.clone(),
        size: given.size,
        after: given.after.clone(),
        state,
        now: None,
        share: None,
        // Only a step that has begun has finished tasks (section 8.1).
        tasks: given
            .tasks
            .iter()
            .map(|task| Task {
                name: task.name.clone(),
                done: begun && task.done || finished,
            })
            .collect(),
        owners: if begun {
            vec![by.conversation.to_owned()]
        } else {
            Vec::new()
        },
        // Times are facts: when a step began that comes as begun, nobody saw.
        started: None,
        ended: None,
        order: 0,
        by: by.claim(),
        reason,
        part: 0.0,
        minutes: given.minutes,
        undone: None,
    }
}

/// The first `f<n>` that no feature has.
fn free_id<'a>(taken: impl Iterator<Item = &'a Feature>) -> String {
    let highest = taken
        .filter_map(|f| f.id.strip_prefix('f')?.parse::<u32>().ok())
        .max();
    format!("f{}", highest.unwrap_or(0) + 1)
}

/// The names of a circle, from one of them to itself again: each comes after the next one.
fn circle<'a>(nodes: impl Iterator<Item = (&'a str, &'a [String])>) -> Option<Vec<&'a str>> {
    let nodes: Vec<(&str, &[String])> = nodes.collect();
    let index: HashMap<&str, usize> = nodes.iter().enumerate().map(|(i, n)| (n.0, i)).collect();
    #[derive(Clone, Copy, PartialEq)]
    enum Seen {
        No,
        /// On the way that is walked now.
        Here,
        Left,
    }
    let mut seen = vec![Seen::No; nodes.len()];
    for first in 0..nodes.len() {
        if seen[first] != Seen::No {
            continue;
        }
        seen[first] = Seen::Here;
        // The way so far: a node and how many of the ones before it were looked at.
        let mut way = vec![(first, 0)];
        while let Some((node, looked)) = way.last_mut() {
            let Some(next) = nodes[*node].1.get(*looked) else {
                seen[*node] = Seen::Left;
                way.pop();
                continue;
            };
            *looked += 1;
            let Some(&next) = index.get(next.as_str()) else {
                continue;
            };
            match seen[next] {
                Seen::Left => {}
                Seen::No => {
                    seen[next] = Seen::Here;
                    way.push((next, 0));
                }
                Seen::Here => {
                    let start = way.iter().position(|(node, _)| *node == next)?;
                    let mut names: Vec<&str> =
                        way[start..].iter().map(|(n, _)| nodes[*n].0).collect();
                    names.push(nodes[next].0);
                    return Some(names);
                }
            }
        }
    }
    None
}

/// `a after b after a`, the middle of a long one left out.
fn chain(circle: &[&str]) -> String {
    const MOST: usize = 10;
    match circle {
        [start @ .., last] if circle.len() > MOST => {
            format!("{} after … after {last}", start[..MOST - 2].join(" after "))
        }
        _ => circle.join(" after "),
    }
}

/// The names in a message, at most this many.
const LISTED: usize = 12;

pub fn some_of<'a>(names: impl Iterator<Item = &'a str>) -> String {
    let names: Vec<&str> = names.collect();
    match names.len() {
        0..=LISTED => listed(names, "and"),
        all => format!("{} and {} more", names[..LISTED].join(", "), all - LISTED),
    }
}

/// The steps of the plan for somebody who named one it does not hold: all of them when they are
/// few, else those with a word in common.
fn known_steps(steps: &[Step], wanted: &str) -> String {
    let there = || {
        steps
            .iter()
            .filter(|s| s.state != StepState::Dropped)
            .map(|s| s.id.as_str())
    };
    match there().count() {
        0 => return "It has no steps that count.".to_owned(),
        1..=LISTED => return format!("The steps are {}.", listed(there(), "and")),
        _ => {}
    }
    let wanted: HashSet<String> = wanted
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| word.chars().count() > 2)
        .map(str::to_lowercase)
        .collect();
    let close: Vec<&str> = there()
        .filter(|id| id.split('-').any(|word| wanted.contains(word)))
        .take(LISTED)
        .collect();
    if close.is_empty() {
        "get_plan lists the steps.".to_owned()
    } else {
        format!(
            "Steps with a like ID are {}; get_plan lists all.",
            listed(close, "and")
        )
    }
}

/// One change of a report on the plan as the ones before it left it. Returns the percentage before
/// and after. An error says which change it is, what is wrong and what to send instead; the plan
/// is of no use after it.
pub fn apply(plan: &mut Plan, number: usize, change: &Change, by: &By<'_>) -> Told<(u32, u32)> {
    let at = place(number, change.op());
    let id = change.step.as_str();
    match &change.deed {
        Deed::Start { now } => {
            let step = begin(plan, &at, id, by)?;
            if now.is_some() {
                step.now.clone_from(now);
            }
        }
        Deed::Now { text, share } => {
            let step = begin(plan, &at, id, by)?;
            step.now = Some(text.clone());
            if share.is_some() {
                step.share = *share;
            }
        }
        Deed::TaskDone { task } => task_done(plan, &at, id, task, by)?,
        Deed::Done => {
            let step = counting(plan, &at, id)?;
            // Sent twice, or finished by two conversations: the first end stays.
            if step.state != StepState::Done {
                step.state = StepState::Done;
                step.ended = Some(by.at);
                step.undone = None;
                step.now = None;
                step.share = None;
                for task in &mut step.tasks {
                    task.done = true;
                }
                works(step, by);
                wake(plan);
            }
        }
        Deed::Reopen { .. } => {
            let step = counting(plan, &at, id)?;
            match step.state {
                StepState::Done => {}
                // One that an undo set back is taken up again, and began with that.
                StepState::Todo if step.undone.is_some() => step.started = Some(by.at),
                StepState::Doing => {
                    return Err(format!(
                        "{at}: \"{id}\" is in progress. Send now or task_done for the work on it."
                    ));
                }
                _ => {
                    return Err(format!(
                        "{at}: \"{id}\" has not begun. Send start to begin it."
                    ));
                }
            }
            step.state = StepState::Doing;
            step.ended = None;
            step.undone = None;
            // How much of a finished step still holds nobody said: its tasks are open again, so
            // that the percentage never tells more than was reported.
            for task in &mut step.tasks {
                task.done = false;
            }
            works(step, by);
            wake(plan);
        }
        Deed::Add { .. } => add(plan, &at, id, &change.deed, by)?,
        Deed::Split { into, reason } => split(plan, &at, id, into, reason, by)?,
        Deed::Drop { reason } => {
            let step = counting(plan, &at, id)?;
            step.state = StepState::Dropped;
            step.now = None;
            step.by = by.claim();
            step.reason = by.reason(ReasonKind::Dropped, reason);
            let before = step.after.clone();
            hand_on(plan, id, &before);
        }
        Deed::Resize {
            size,
            minutes,
            reason,
        } => {
            let step = counting(plan, &at, id)?;
            step.size = *size;
            step.minutes = minutes.or(step.minutes);
            step.by = by.claim();
            step.reason = by.reason(ReasonKind::Resized, reason);
        }
        Deed::Rename { name } => {
            let step = counting(plan, &at, id)?;
            step.name.clone_from(name);
            step.by = by.claim();
        }
        Deed::Move { after, reason } => {
            counting(plan, &at, id)?;
            all_known(plan, &at, "after", after)?;
            let step = counting(plan, &at, id)?;
            step.after.clone_from(after);
            step.by = by.claim();
            match reason {
                Some(reason) => step.reason = by.reason(ReasonKind::Moved, reason),
                // Why it was moved before says nothing of this move.
                None => step.reason = step.reason.take().filter(|r| r.kind != ReasonKind::Moved),
            }
            no_circle(plan, &at, "Send an after without a step that waits for it.")?;
        }
    }
    settle(plan);
    let before = plan.percent.value;
    let now = percent::of(&plan.steps);
    let after = now.value;
    plan.percent = Percent {
        was: plan.percent.was.take(),
        ..now
    };
    Ok((before, after))
}

/// A plan is done when a step counts and every one that counts is done, and goes on when that is not
/// so any more (section 8.3). One that waits for the person's word stays proposed.
pub fn settle(plan: &mut Plan) {
    let open = |s: &Step| matches!(s.state, StepState::Todo | StepState::Doing);
    let finished = !percent::is_empty(plan) && !plan.steps.iter().any(open);
    plan.state = match plan.state {
        PlanState::Active if finished => PlanState::Done,
        PlanState::Done if !finished => PlanState::Active,
        state => state,
    };
}

/// Work on a proposed plan starts it (section 8.1).
fn wake(plan: &mut Plan) {
    if plan.state == PlanState::Proposed {
        plan.state = PlanState::Active;
    }
}

/// The conversation works on the step.
fn works(step: &mut Step, by: &By<'_>) {
    if !step.owners.iter().any(|owner| owner == by.conversation) {
        step.owners.push(by.conversation.to_owned());
    }
    step.by = by.claim();
}

/// The step `id`, when it is one that counts.
fn counting<'a>(plan: &'a mut Plan, at: &str, id: &str) -> Told<&'a mut Step> {
    let Some(i) = plan.steps.iter().position(|s| s.id == id) else {
        return Err(format!(
            "{at}: the plan has no step \"{id}\". {}",
            known_steps(&plan.steps, id)
        ));
    };
    let step = &mut plan.steps[i];
    if step.state == StepState::Dropped {
        let why = step.reason.as_ref().map_or("", |r| r.text.as_str());
        return Err(format!(
            "{at}: \"{id}\" was dropped (\"{why}\"). Add a step with a new ID when it is needed \
             after all."
        ));
    }
    Ok(step)
}

/// The step `id` in progress, begun by this change when nobody has begun it. What it comes after
/// may still be open: what an agent works on is a fact.
fn begin<'a>(plan: &'a mut Plan, at: &str, id: &str, by: &By<'_>) -> Told<&'a mut Step> {
    let step = counting(plan, at, id)?;
    match step.state {
        StepState::Done => {
            return Err(format!(
                "{at}: \"{id}\" is done already. Send reopen first when it is worked on again."
            ));
        }
        StepState::Todo => {
            step.state = StepState::Doing;
            step.started = Some(by.at);
            step.undone = None;
        }
        _ => {}
    }
    works(step, by);
    wake(plan);
    counting(plan, at, id)
}

fn task_done(plan: &mut Plan, at: &str, id: &str, task: &str, by: &By<'_>) -> Told<()> {
    let step = counting(plan, at, id)?;
    let named = |t: &Task| key(&t.name) == key(task);
    // Two tasks may have the same name: the open one is meant.
    let found = step
        .tasks
        .iter()
        .position(|t| !t.done && named(t))
        .or_else(|| step.tasks.iter().position(named));
    let Some(found) = found else {
        let open: Vec<&str> = step
            .tasks
            .iter()
            .filter(|t| !t.done)
            .map(|t| t.name.as_str())
            .collect();
        return Err(if step.tasks.is_empty() {
            format!(
                "{at}: \"{id}\" has no tasks. Send now with share, or done when it is finished."
            )
        } else if open.is_empty() {
            format!(
                "{at}: \"{id}\" has no task \"{}\", and all its tasks are done. Send done when the \
                 step is finished.",
                cut(task)
            )
        } else {
            format!(
                "{at}: \"{id}\" has no task \"{}\". Its open tasks are: {}.",
                cut(task),
                open.join("; ")
            )
        });
    };
    // A finished step has finished all its tasks.
    if step.state != StepState::Done {
        begin(plan, at, id, by)?.tasks[found].done = true;
    }
    Ok(())
}

/// Refuses a list that names a step the plan does not hold or one that was dropped.
fn all_known(plan: &Plan, at: &str, field: &str, ids: &[String]) -> Told<()> {
    for id in ids {
        match plan.steps.iter().find(|s| s.id == *id) {
            None => {
                return Err(format!(
                    "{at}: {field} names \"{}\", which is no step of the plan. {}",
                    cut(id),
                    known_steps(&plan.steps, id)
                ));
            }
            Some(step) if step.state == StepState::Dropped => {
                return Err(format!(
                    "{at}: {field} names \"{id}\", which was dropped. Leave it out, or name what \
                     came before it{}.",
                    match step.after.is_empty() {
                        true => String::new(),
                        false => format!(
                            " ({})",
                            listed(step.after.iter().map(String::as_str), "and")
                        ),
                    }
                ));
            }
            Some(_) => {}
        }
    }
    Ok(())
}

fn no_circle(plan: &Plan, at: &str, instead: &str) -> Told<()> {
    match circle(plan.steps.iter().map(|s| (s.id.as_str(), &s.after[..]))) {
        None => Ok(()),
        Some(circle) => Err(format!(
            "{at}: a step would wait for itself, {}. {instead}",
            chain(&circle)
        )),
    }
}

/// What waited for the step `id` waits for `instead`.
fn hand_on(plan: &mut Plan, id: &str, instead: &[String]) {
    for step in &mut plan.steps {
        let Some(i) = step.after.iter().position(|before| before == id) else {
            continue;
        };
        step.after.remove(i);
        let mut place = i;
        for new in instead {
            if !step.after.contains(new) {
                step.after.insert(place, new.clone());
                place += 1;
            }
        }
    }
}

fn free_step(plan: &Plan, at: &str, id: &str) -> Told<()> {
    match plan.steps.iter().find(|s| s.id == id) {
        None => Ok(()),
        Some(step) => Err(format!(
            "{at}: \"{id}\" is the ID of the step \"{}\"{} already. Send another ID.",
            step.name,
            if step.state == StepState::Dropped {
                ", which was dropped,"
            } else {
                ""
            }
        )),
    }
}

fn room(plan: &Plan, at: &str, more: usize) -> Told<()> {
    if plan.steps.len() + more > STEPS {
        return Err(format!(
            "{at}: the plan has {} steps, and {STEPS} is the most. Send the work as tasks of a step, \
             or make a step larger with resize.",
            plan.steps.len()
        ));
    }
    Ok(())
}

fn add(plan: &mut Plan, at: &str, id: &str, deed: &Deed, by: &By<'_>) -> Told<()> {
    let Deed::Add {
        name,
        size,
        minutes,
        feature,
        after,
        before,
        tasks,
        reason,
    } = deed
    else {
        return Ok(());
    };
    free_step(plan, at, id)?;
    room(plan, at, 1)?;
    all_known(plan, at, "after", after)?;
    all_known(plan, at, "before", before)?;
    let home = match plan.features.iter().find(|f| key(&f.name) == key(feature)) {
        Some(known) => known.id.clone(),
        None => {
            if plan.features.len() >= FEATURES {
                return Err(format!(
                    "{at}: the plan has {FEATURES} features, which is the most. Send the name of \
                     one of them as feature."
                ));
            }
            let id = free_id(plan.features.iter());
            plan.features.push(Feature {
                id: id.clone(),
                name: feature.clone(),
                after: Vec::new(),
                order: 0,
                percent: 0,
            });
            id
        }
    };
    let step = new_step(
        &GivenStep {
            id: id.to_owned(),
            name: name.clone(),
            size: *size,
            minutes: *minutes,
            after: after.clone(),
            state: Begun::No,
            tasks: tasks.clone(),
        },
        &home,
        by,
        by.reason(ReasonKind::Added, reason),
    );
    // Its place in the feature: before the first step that waits for it, else behind the last one
    // it waits for, else at the end.
    let near = |ids: &[String], last: bool| {
        let mut found = plan
            .steps
            .iter()
            .enumerate()
            .filter(|(_, s)| s.feature == home && ids.contains(&s.id))
            .map(|(i, _)| i);
        if last {
            found.next_back()
        } else {
            found.next()
        }
    };
    let index = near(before, false)
        .or_else(|| near(after, true).map(|i| i + 1))
        .or_else(|| {
            let last = plan.steps.iter().rposition(|s| s.feature == home);
            last.map(|i| i + 1)
        })
        .unwrap_or(plan.steps.len());
    for waiting in &mut plan.steps {
        if before.contains(&waiting.id) {
            waiting.after.push(id.to_owned());
        }
    }
    plan.steps.insert(index, step);
    no_circle(plan, at, "Take one of them out of after or before.")
}

fn split(
    plan: &mut Plan,
    at: &str,
    id: &str,
    into: &[GivenStep],
    reason: &str,
    by: &By<'_>,
) -> Told<()> {
    let old = counting(plan, at, id)?;
    if old.state == StepState::Done {
        return Err(format!(
            "{at}: \"{id}\" is done already. Send add for more work, or reopen before split."
        ));
    }
    let (feature, came_before) = (old.feature.clone(), old.after.clone());
    room(plan, at, into.len() - 1)?;
    let parts: HashSet<&str> = into.iter().map(|part| part.id.as_str()).collect();
    if parts.len() < into.len() {
        return Err(format!(
            "{at}: two parts have the same ID. Give each part an ID of its own."
        ));
    }
    for part in into {
        // The step that is split gives its ID free.
        if part.id != id {
            free_step(plan, at, &part.id)?;
        }
        let others: Vec<String> = part
            .after
            .iter()
            .filter(|before| !parts.contains(before.as_str()))
            .cloned()
            .collect();
        if others.iter().any(|other| other == id) {
            return Err(format!(
                "{at}: {} comes after \"{id}\", which the parts replace. Name another part, or \
                 leave it out.",
                part.id
            ));
        }
        all_known(plan, at, "after", &others)?;
    }
    let steps: Vec<Step> = into
        .iter()
        .map(|part| {
            let mut step = new_step(part, &feature, by, by.reason(ReasonKind::Split, reason));
            if !step
                .after
                .iter()
                .any(|before| parts.contains(before.as_str()))
            {
                let own = std::mem::replace(&mut step.after, came_before.clone());
                for before in own {
                    if !step.after.contains(&before) {
                        step.after.push(before);
                    }
                }
            }
            step
        })
        .collect();
    let last: Vec<String> = into
        .iter()
        .filter(|part| !into.iter().any(|other| other.after.contains(&part.id)))
        .map(|part| part.id.clone())
        .collect();
    let begun = steps.iter().any(|part| part.state != StepState::Todo);
    let place = plan.steps.iter().position(|s| s.id == id).unwrap_or(0);
    plan.steps.remove(place);
    hand_on(plan, id, &last);
    plan.steps.splice(place..place, steps);
    if begun {
        wake(plan);
    }
    no_circle(plan, at, "Take one of them out of the after of a part.")
}
