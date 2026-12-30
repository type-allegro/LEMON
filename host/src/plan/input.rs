//! What an agent sends: a plan (`set_plan`) or changes of one (`report_progress`), read with an
//! answer the agent can act on (docs/desktop.md sections 8.3 and 8.5). Here the form is checked;
//! `edit` checks what it means for the plan as it is.
use super::{model::Task, words};
use serde_json::{Map, Value};

/// At most this much of a kind in one plan, step or report.
pub const FEATURES: usize = 60;
pub const STEPS: usize = 400;
pub const TASKS: usize = 40;
pub const CHANGES: usize = 40;
pub const PARTS: std::ops::RangeInclusive<usize> = 2..=8;

/// The ops of `report_progress` with the fields each one takes beside `op` and `step`.
pub const OPS: [(&str, &[&str]); 11] = [
    ("start", &["now"]),
    ("now", &["text", "share"]),
    ("task_done", &["task"]),
    ("done", &[]),
    ("reopen", &["reason"]),
    (
        "add",
        &[
            "name", "size", "minutes", "feature", "after", "before", "tasks", "reason",
        ],
    ),
    ("split", &["into", "reason"]),
    ("drop", &["reason"]),
    ("resize", &["size", "minutes", "reason"]),
    ("rename", &["name"]),
    ("move", &["after", "reason"]),
];

/// A plan as it was sent.
#[derive(Debug, PartialEq)]
pub struct Given {
    pub title: String,
    pub features: Vec<GivenFeature>,
    pub replace: Option<String>,
    pub ask: bool,
}

#[derive(Debug, PartialEq)]
pub struct GivenFeature {
    pub name: String,
    pub after: Vec<String>,
    pub steps: Vec<GivenStep>,
}

/// A step of a plan, or a part of a step that is split.
#[derive(Debug, PartialEq)]
pub struct GivenStep {
    pub id: String,
    pub name: String,
    pub size: u32,
    pub minutes: Option<f64>,
    pub after: Vec<String>,
    pub state: Begun,
    pub tasks: Vec<Task>,
}

/// How far a step is that comes with the plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Begun {
    No,
    Doing,
    Done,
}

/// One change of a report.
#[derive(Debug, PartialEq)]
pub struct Change {
    pub step: String,
    pub deed: Deed,
}

#[derive(Debug, PartialEq)]
pub enum Deed {
    Start {
        now: Option<String>,
    },
    Now {
        text: String,
        share: Option<f64>,
    },
    TaskDone {
        task: String,
    },
    Done,
    Reopen {
        reason: Option<String>,
    },
    Add {
        name: String,
        size: u32,
        minutes: Option<f64>,
        feature: String,
        after: Vec<String>,
        before: Vec<String>,
        tasks: Vec<Task>,
        reason: String,
    },
    Split {
        into: Vec<GivenStep>,
        reason: String,
    },
    Drop {
        reason: String,
    },
    Resize {
        size: u32,
        /// The step keeps the ones it has when the change names none.
        minutes: Option<f64>,
        reason: String,
    },
    Rename {
        name: String,
    },
    Move {
        after: Vec<String>,
        reason: Option<String>,
    },
}

impl Change {
    pub fn op(&self) -> &'static str {
        match self.deed {
            Deed::Start { .. } => "start",
            Deed::Now { .. } => "now",
            Deed::TaskDone { .. } => "task_done",
            Deed::Done => "done",
            Deed::Reopen { .. } => "reopen",
            Deed::Add { .. } => "add",
            Deed::Split { .. } => "split",
            Deed::Drop { .. } => "drop",
            Deed::Resize { .. } => "resize",
            Deed::Rename { .. } => "rename",
            Deed::Move { .. } => "move",
        }
    }

    pub fn reason(&self) -> Option<&str> {
        match &self.deed {
            Deed::Reopen { reason } | Deed::Move { reason, .. } => reason.as_deref(),
            Deed::Add { reason, .. }
            | Deed::Split { reason, .. }
            | Deed::Drop { reason }
            | Deed::Resize { reason, .. } => Some(reason),
            _ => None,
        }
    }
}

type Read<T> = Result<T, String>;

const SIZE: &str = "a whole number from 1 (small) to 5 (large)";
const MINUTES: &str = "a number greater than 0 and at most 1440, such as 15";
const IDS: &str = "a list of step IDs";
const GOOD_ID: &str = "Send small letters, digits and hyphens, 40 at most, such as read-dates.";

/// One object of what was sent, with the words that say where it is.
struct Fields<'a> {
    at: &'a str,
    map: &'a Map<String, Value>,
}

impl<'a> Fields<'a> {
    /// The object `value` with no other fields than `allowed`. A field that is `null` counts as
    /// one that is not there: some models send every field.
    fn new(at: &'a str, value: &'a Value, allowed: &[&str]) -> Read<Self> {
        let Some(map) = value.as_object() else {
            return Err(format!(
                "{at}: this is no object. Send {{ {} }}.",
                allowed.join(", ")
            ));
        };
        let strange = map
            .iter()
            .find(|(name, value)| !value.is_null() && !allowed.contains(&name.as_str()));
        match strange {
            Some((name, _)) => Err(format!(
                "{at}: \"{}\" is no field here. The fields are {}.",
                cut(name),
                listed(allowed.iter().copied(), "and"),
            )),
            None => Ok(Self { at, map }),
        }
    }

    fn get(&self, name: &str) -> Option<&'a Value> {
        self.map.get(name).filter(|value| !value.is_null())
    }

    fn need(&self, name: &str, what: &str) -> Read<&'a Value> {
        self.get(name)
            .ok_or_else(|| format!("{}: {name} is missing. Send {what}.", self.at))
    }

    /// A text on one line of 1 to `max` characters.
    fn text(&self, name: &str, max: usize, example: &str) -> Read<String> {
        let what = format!("1 to {max} characters, such as \"{example}\"");
        let value = self.need(name, &what)?;
        text(self.at, name, value, max, example)
    }

    /// A text that a person reads on the map: no path and no file name.
    fn name(&self, name: &str, max: usize, example: &str) -> Read<String> {
        let text = self.text(name, max, example)?;
        plain(self.at, name, text, example)
    }

    fn reason(&self) -> Read<String> {
        self.text("reason", words::REASON, "The file has a second date column")
    }

    fn reason_or_none(&self) -> Read<Option<String>> {
        match self.get("reason") {
            None => Ok(None),
            Some(_) => self.reason().map(Some),
        }
    }

    fn id(&self, name: &str) -> Read<String> {
        let value = self.need(name, "the ID of a step, such as read-dates")?;
        match value.as_str().map(str::trim) {
            Some(id) if words::is_id(id) => Ok(id.to_owned()),
            Some(other) => Err(format!(
                "{}: \"{}\" is no ID. {GOOD_ID}",
                self.at,
                cut(other)
            )),
            None => Err(format!("{}: {name} is no text. {GOOD_ID}", self.at)),
        }
    }

    fn size(&self) -> Read<u32> {
        let value = self.need("size", SIZE)?;
        value
            .as_f64()
            .filter(|size| size.fract() == 0.0 && (1.0..=5.0).contains(size))
            .map(|size| size as u32)
            .ok_or_else(|| format!("{}: size is {}. Send {SIZE}.", self.at, shown(value)))
    }

    /// The minutes the agent expects a step to take, to one decimal.
    fn minutes(&self) -> Read<Option<f64>> {
        let Some(value) = self.get("minutes") else {
            return Ok(None);
        };
        value
            .as_f64()
            .filter(|minutes| *minutes > 0.0 && *minutes <= 1440.0)
            // The least that is kept is a tenth: a step takes more than nothing.
            .map(|minutes| Some(((minutes * 10.0).round() / 10.0).max(0.1)))
            .ok_or_else(|| format!("{}: minutes is {}. Send {MINUTES}.", self.at, shown(value)))
    }

    /// A list, empty when it is not there.
    fn list(&self, name: &str, what: &str) -> Read<&'a [Value]> {
        match self.get(name) {
            None => Ok(&[]),
            Some(Value::Array(list)) => Ok(list),
            Some(_) => Err(format!("{}: {name} is no list. Send {what}.", self.at)),
        }
    }

    /// The names in a list, each once.
    fn names(&self, name: &str, what: &str) -> Read<Vec<String>> {
        let mut names: Vec<String> = Vec::new();
        for value in self.list(name, what)? {
            let Some(text) = value.as_str() else {
                return Err(format!(
                    "{}: {name} holds {}. Send {what}.",
                    self.at,
                    shown(value)
                ));
            };
            let text = words::line(text);
            if !names.contains(&text) {
                names.push(text);
            }
        }
        Ok(names)
    }

    fn tasks(&self) -> Read<Vec<Task>> {
        let list = self.list("tasks", "the names of its tasks")?;
        if list.len() > TASKS {
            return Err(format!(
                "{}: it has {} tasks, {TASKS} is the most. Send fewer, or split the step.",
                self.at,
                list.len()
            ));
        }
        const EXAMPLE: &str = "Dates with a time zone";
        list.iter()
            .enumerate()
            .map(|(i, value)| {
                let at = format!("{}, task {}", self.at, i + 1);
                let (name, done) = match value {
                    Value::Object(_) => {
                        let fields = Fields::new(&at, value, &["name", "done"])?;
                        let done = fields.flag("done")?;
                        (fields.name("name", words::TASK, EXAMPLE)?, done)
                    }
                    _ => {
                        let name = text(&at, "its name", value, words::TASK, EXAMPLE)?;
                        (plain(&at, "its name", name, EXAMPLE)?, false)
                    }
                };
                Ok(Task { name, done })
            })
            .collect()
    }

    fn flag(&self, name: &str) -> Read<bool> {
        match self.get(name) {
            None => Ok(false),
            Some(Value::Bool(flag)) => Ok(*flag),
            Some(other) => Err(format!(
                "{}: {name} is {}. Send true or false.",
                self.at,
                shown(other)
            )),
        }
    }
}

fn text(at: &str, name: &str, value: &Value, max: usize, example: &str) -> Read<String> {
    let Some(text) = value.as_str() else {
        return Err(format!(
            "{at}: {name} is no text. Send 1 to {max} characters, such as \"{example}\"."
        ));
    };
    let text = words::line(text);
    let count = words::count(&text);
    if count == 0 {
        return Err(format!(
            "{at}: {name} is empty. Send 1 to {max} characters, such as \"{example}\"."
        ));
    }
    if count > max {
        return Err(format!(
            "{at}: {name} has {count} characters, {max} is the most. Send a shorter one, such as \
             \"{example}\"."
        ));
    }
    if text.chars().any(char::is_control) {
        return Err(format!(
            "{at}: {name} holds a character that cannot be shown. Send plain text, such as \
             \"{example}\"."
        ));
    }
    Ok(text)
}

fn plain(at: &str, name: &str, text: String, example: &str) -> Read<String> {
    match words::place_in(&text) {
        None => Ok(text),
        Some(place) => Err(format!(
            "{at}: {name} holds \"{}\", a path or a file name. Say what the person gets, such as \
             \"{example}\".",
            cut(place)
        )),
    }
}

/// A value of the wrong kind as a message names it.
fn shown(value: &Value) -> String {
    match value {
        Value::Array(_) => "a list".to_owned(),
        Value::Object(_) => "an object".to_owned(),
        Value::String(text) => format!("\"{}\"", cut(text)),
        other => cut(&other.to_string()),
    }
}

/// The start of a text that may be long.
pub fn cut(text: &str) -> String {
    words::short(text, 60)
}

/// `a, b and c`.
pub fn listed<'a>(names: impl IntoIterator<Item = &'a str>, joined: &str) -> String {
    let names: Vec<&str> = names.into_iter().collect();
    match names.split_last() {
        None => String::new(),
        Some((only, [])) => (*only).to_owned(),
        Some((last, others)) => format!("{} {joined} {last}", others.join(", ")),
    }
}

/// Reads what `set_plan` takes.
pub fn plan(value: &Value) -> Read<Given> {
    let fields = Fields::new("The plan", value, &["title", "features", "replace", "ask"])?;
    let title = fields.text("title", words::TITLE, "Export dates as CSV")?;
    let replace = match fields.get("replace") {
        None => None,
        Some(_) => Some(fields.text(
            "replace",
            words::REASON,
            "The person asked for a new plan with two exports",
        )?),
    };
    let ask = fields.flag("ask")?;
    const FORM: &str = "a list of features, each with a name and its steps";
    fields.need("features", FORM)?;
    let list = fields.list("features", FORM)?;
    if list.is_empty() || list.len() > FEATURES {
        return Err(format!(
            "The plan: it has {} features. Send 1 to {FEATURES}.",
            list.len()
        ));
    }
    let features = list
        .iter()
        .enumerate()
        .map(|(i, value)| feature(i + 1, value))
        .collect::<Read<Vec<_>>>()?;
    let steps: usize = features.iter().map(|feature| feature.steps.len()).sum();
    if steps > STEPS {
        return Err(format!(
            "The plan: it has {steps} steps, {STEPS} is the most. Send larger steps, with tasks \
             inside them."
        ));
    }
    Ok(Given {
        title,
        features,
        replace,
        ask,
    })
}

fn feature(place: usize, value: &Value) -> Read<GivenFeature> {
    let at = format!("Feature {place}");
    let fields = Fields::new(&at, value, &["name", "after", "steps"])?;
    let name = fields.name("name", words::NAME, "Read dates")?;
    let after = fields.names("after", "a list of names of features")?;
    let list = fields.list("steps", "a list of steps, each with id, name and size")?;
    if list.is_empty() {
        return Err(format!(
            "{at} (\"{name}\"): it has no steps. Send at least one, with id, name and size."
        ));
    }
    let steps = list
        .iter()
        .enumerate()
        .map(|(i, value)| step(&format!("Step {} of feature {place}", i + 1), value))
        .collect::<Read<Vec<_>>>()?;
    Ok(GivenFeature { name, after, steps })
}

/// A step of a plan, or a part of one that is split.
fn step(at: &str, value: &Value) -> Read<GivenStep> {
    let fields = Fields::new(
        at,
        value,
        &["id", "name", "size", "minutes", "after", "state", "tasks"],
    )?;
    let id = fields.id("id")?;
    let at = format!("{at} ({id})");
    let fields = Fields {
        at: &at,
        map: fields.map,
    };
    let state = match fields.get("state") {
        None => Begun::No,
        Some(Value::String(state)) if state == "todo" => Begun::No,
        Some(Value::String(state)) if state == "doing" => Begun::Doing,
        Some(Value::String(state)) if state == "done" => Begun::Done,
        Some(other) => {
            return Err(format!(
                "{at}: state is {}. Send todo, doing or done.",
                shown(other)
            ));
        }
    };
    Ok(GivenStep {
        name: fields.name("name", words::NAME, "Read dates from a file")?,
        size: fields.size()?,
        minutes: fields.minutes()?,
        after: fields.names("after", IDS)?,
        state,
        tasks: fields.tasks()?,
        id,
    })
}

/// Reads the changes of a report, each with its place in it.
pub fn changes(value: &Value) -> Read<Vec<Change>> {
    let Some(list) = value.as_array() else {
        return Err(
            "changes is no list. Send 1 to 40 changes, such as { op: \"start\", step: \"read-dates\" }."
                .to_owned(),
        );
    };
    if list.is_empty() || list.len() > CHANGES {
        return Err(format!(
            "The report has {} changes. Send 1 to {CHANGES}, and more in the next call.",
            list.len()
        ));
    }
    list.iter()
        .enumerate()
        .map(|(i, value)| change(i + 1, value))
        .collect()
}

/// How a message names a change: `Change 3 (add)`.
pub fn place(place: usize, op: &str) -> String {
    format!("Change {place} ({op})")
}

fn change(number: usize, value: &Value) -> Read<Change> {
    let ops = || listed(OPS.iter().map(|(op, _)| *op), "or");
    let Some(op) = value.get("op").filter(|op| !op.is_null()) else {
        return Err(format!("Change {number}: op is missing. Send {}.", ops()));
    };
    let Some((op, own)) = OPS.iter().find(|(name, _)| op.as_str() == Some(name)) else {
        return Err(format!(
            "Change {number}: {} is no op. Send {}.",
            shown(op),
            ops()
        ));
    };
    let at = place(number, op);
    let allowed = [&["op", "step"], *own].concat();
    let fields = Fields::new(&at, value, &allowed)?;
    let step_id = fields.id("step")?;
    const NAME: &str = "Read dates from a file";
    const NOW: &str = "Reading dates with a time zone";
    let deed = match *op {
        "start" => Deed::Start {
            now: match fields.get("now") {
                None => None,
                Some(_) => Some(fields.name("now", words::NOW, NOW)?),
            },
        },
        "now" => Deed::Now {
            text: fields.name("text", words::NOW, NOW)?,
            share: match fields.get("share") {
                None => None,
                Some(value) => Some(
                    value
                        .as_f64()
                        .filter(|share| (0.0..=1.0).contains(share))
                        .ok_or_else(|| {
                            format!(
                                "{at}: share is {}. Send the finished part of the step from 0 to \
                                 1, such as 0.5.",
                                shown(value)
                            )
                        })?,
                ),
            },
        },
        "task_done" => Deed::TaskDone {
            task: words::line(
                fields
                    .need("task", "the name of a task of the step")?
                    .as_str()
                    .ok_or_else(|| {
                        format!("{at}: task is no text. Send the name of a task of the step.")
                    })?,
            ),
        },
        "done" => Deed::Done,
        "reopen" => Deed::Reopen {
            reason: fields.reason_or_none()?,
        },
        "add" => Deed::Add {
            name: fields.name("name", words::NAME, NAME)?,
            size: fields.size()?,
            minutes: fields.minutes()?,
            feature: fields.name("feature", words::NAME, "Read dates")?,
            after: fields.names("after", IDS)?,
            before: fields.names("before", IDS)?,
            tasks: fields.tasks()?,
            reason: fields.reason()?,
        },
        "split" => {
            const FORM: &str = "2 to 8 parts, each with id, name and size";
            fields.need("into", FORM)?;
            let list = fields.list("into", FORM)?;
            if !PARTS.contains(&list.len()) {
                return Err(format!("{at}: into has {} parts. Send {FORM}.", list.len()));
            }
            Deed::Split {
                into: list
                    .iter()
                    .enumerate()
                    .map(|(i, value)| step(&format!("{at}, part {}", i + 1), value))
                    .collect::<Read<Vec<_>>>()?,
                reason: fields.reason()?,
            }
        }
        "drop" => Deed::Drop {
            reason: fields.reason()?,
        },
        "resize" => Deed::Resize {
            size: fields.size()?,
            minutes: fields.minutes()?,
            reason: fields.reason()?,
        },
        "rename" => Deed::Rename {
            name: fields.name("name", words::NAME, NAME)?,
        },
        _ => {
            fields.need("after", IDS)?;
            Deed::Move {
                after: fields.names("after", IDS)?,
                reason: fields.reason_or_none()?,
            }
        }
    };
    Ok(Change {
        step: step_id,
        deed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn refused(value: Value) -> String {
        changes(&json!([value])).unwrap_err()
    }

    #[test]
    fn each_mistake_in_a_change_is_named_with_what_to_send_instead() {
        let long = "x".repeat(41);
        let add = |field: &str, value: Value| {
            let mut change = json!({"op": "add", "step": "a", "name": "Read dates", "size": 2,
                                    "feature": "Dates", "reason": "r"});
            change[field] = value;
            refused(change)
        };
        for (said, wanted) in [
            (
                refused(json!({"step": "a"})),
                "Change 1: op is missing. Send start, now, task_done, done, reopen, add, split, \
                 drop, resize, rename or move.",
            ),
            (
                refused(json!({"op": "begin", "step": "a"})),
                "Change 1: \"begin\" is no op. Send start, now, task_done, done, reopen, add, split, \
                 drop, resize, rename or move.",
            ),
            (
                refused(json!({"op": "start"})),
                "Change 1 (start): step is missing. Send the ID of a step, such as read-dates.",
            ),
            (
                refused(json!({"op": "start", "step": "Read Dates"})),
                "Change 1 (start): \"Read Dates\" is no ID. Send small letters, digits and hyphens, \
                 40 at most, such as read-dates.",
            ),
            (
                refused(json!({"op": "start", "step": "a", "text": "x"})),
                "Change 1 (start): \"text\" is no field here. The fields are op, step and now.",
            ),
            (
                refused(json!({"op": "now", "step": "a", "text": "Fixing dates.ts"})),
                "Change 1 (now): text holds \"dates.ts\", a path or a file name. Say what the \
                 person gets, such as \"Reading dates with a time zone\".",
            ),
            (
                refused(json!({"op": "now", "step": "a", "text": "x", "share": 60})),
                "Change 1 (now): share is 60. Send the finished part of the step from 0 to 1, such \
                 as 0.5.",
            ),
            (
                refused(json!({"op": "drop", "step": "a"})),
                "Change 1 (drop): reason is missing. Send 1 to 160 characters, such as \"The file \
                 has a second date column\".",
            ),
            (
                refused(json!({"op": "resize", "step": "a", "size": 9, "reason": "r"})),
                "Change 1 (resize): size is 9. Send a whole number from 1 (small) to 5 (large).",
            ),
            (
                refused(
                    json!({"op": "resize", "step": "a", "size": 2, "minutes": 0, "reason": "r"}),
                ),
                "Change 1 (resize): minutes is 0. Send a number greater than 0 and at most 1440, \
                 such as 15.",
            ),
            (
                refused(json!({"op": "move", "step": "a", "reason": "r"})),
                "Change 1 (move): after is missing. Send a list of step IDs.",
            ),
            (
                refused(json!({"op": "move", "step": "a", "after": "b", "reason": "r"})),
                "Change 1 (move): after is no list. Send a list of step IDs.",
            ),
            (
                refused(json!({"op": "split", "step": "a", "into": [], "reason": "r"})),
                "Change 1 (split): into has 0 parts. Send 2 to 8 parts, each with id, name and size.",
            ),
            (
                refused(json!({"op": "split", "step": "a", "reason": "r", "into": [
                    {"id": "b", "name": "B", "size": 1}, {"id": "c", "name": "C"}]})),
                "Change 1 (split), part 2 (c): size is missing. Send a whole number from 1 (small) \
                 to 5 (large).",
            ),
            (
                add("name", json!(long)),
                "Change 1 (add): name has 41 characters, 40 is the most. Send a shorter one, such \
                 as \"Read dates from a file\".",
            ),
            (
                add("name", json!("  ")),
                "Change 1 (add): name is empty. Send 1 to 40 characters, such as \"Read dates from \
                 a file\".",
            ),
            (
                add("name", json!("Read\u{1b}[31m")),
                "Change 1 (add): name holds a character that cannot be shown. Send plain text, such \
                 as \"Read dates from a file\".",
            ),
            (
                add("feature", json!("src/app")),
                "Change 1 (add): feature holds \"src/app\", a path or a file name. Say what the \
                 person gets, such as \"Read dates\".",
            ),
            (
                add("tasks", json!(["One", "Update README.md"])),
                "Change 1 (add), task 2: its name holds \"README.md\", a path or a file name. Say \
                 what the person gets, such as \"Dates with a time zone\".",
            ),
            (
                add("tasks", json!(vec!["One"; 41])),
                "Change 1 (add): it has 41 tasks, 40 is the most. Send fewer, or split the step.",
            ),
            (
                add("reason", json!("r".repeat(161))),
                "Change 1 (add): reason has 161 characters, 160 is the most. Send a shorter one, \
                 such as \"The file has a second date column\".",
            ),
            (
                changes(&json!([])).unwrap_err(),
                "The report has 0 changes. Send 1 to 40, and more in the next call.",
            ),
            (
                changes(&json!(vec![json!({"op": "done", "step": "a"}); 41])).unwrap_err(),
                "The report has 41 changes. Send 1 to 40, and more in the next call.",
            ),
            (
                changes(&json!({"op": "done"})).unwrap_err(),
                "changes is no list. Send 1 to 40 changes, such as { op: \"start\", step: \
                 \"read-dates\" }.",
            ),
        ] {
            assert_eq!(said, wanted);
        }
    }

    #[test]
    fn each_mistake_in_a_plan_is_named_with_what_to_send_instead() {
        let good = json!({"title": "T", "features": [
            {"name": "Dates", "steps": [{"id": "a", "name": "A", "size": 1}]}]});
        let with = |path: &str, value: Value| {
            let mut given = good.clone();
            let (parent, field) = path.rsplit_once('/').unwrap();
            let parent = if parent.is_empty() {
                &mut given
            } else {
                given.pointer_mut(parent).unwrap()
            };
            parent[field] = value;
            plan(&given).unwrap_err()
        };
        let step = "/features/0/steps/0";
        for (said, wanted) in [
            (
                with("/title", json!("x".repeat(81))),
                "The plan: title has 81 characters, 80 is the most. Send a shorter one, such as \
                 \"Export dates as CSV\".",
            ),
            (
                with("/steps", json!([])),
                "The plan: \"steps\" is no field here. The fields are title, features, replace and \
                 ask.",
            ),
            (
                with("/features", json!([])),
                "The plan: it has 0 features. Send 1 to 60.",
            ),
            (
                with("/replace", json!("")),
                "The plan: replace is empty. Send 1 to 160 characters, such as \"The person asked \
                 for a new plan with two exports\".",
            ),
            (
                with("/ask", json!("yes")),
                "The plan: ask is \"yes\". Send true or false.",
            ),
            (
                with("/features/0/steps", json!([])),
                "Feature 1 (\"Dates\"): it has no steps. Send at least one, with id, name and size.",
            ),
            (
                with("/features/0/name", json!("src/dates")),
                "Feature 1: name holds \"src/dates\", a path or a file name. Say what the person \
                 gets, such as \"Read dates\".",
            ),
            (
                with(&format!("{step}/state"), json!("busy")),
                "Step 1 of feature 1 (a): state is \"busy\". Send todo, doing or done.",
            ),
            (
                with(&format!("{step}/size"), json!(2.5)),
                "Step 1 of feature 1 (a): size is 2.5. Send a whole number from 1 (small) to 5 \
                 (large).",
            ),
            (
                with(&format!("{step}/minutes"), json!("an hour")),
                "Step 1 of feature 1 (a): minutes is \"an hour\". Send a number greater than 0 and \
                 at most 1440, such as 15.",
            ),
            (
                with(&format!("{step}/id"), json!("A")),
                "Step 1 of feature 1: \"A\" is no ID. Send small letters, digits and hyphens, 40 at \
                 most, such as read-dates.",
            ),
        ] {
            assert_eq!(said, wanted);
        }
        let many = |features: usize, steps: usize| {
            let step =
                |f: usize, i: usize| json!({"id": format!("s-{f}-{i}"), "name": "S", "size": 1});
            json!({"title": "T", "features": (0..features).map(|f| json!({
                "name": format!("F {f}"),
                "steps": (0..steps).map(|i| step(f, i)).collect::<Vec<_>>()
            })).collect::<Vec<_>>()})
        };
        assert!(plan(&many(60, 1)).is_ok());
        assert_eq!(
            plan(&many(61, 1)).unwrap_err(),
            "The plan: it has 61 features. Send 1 to 60."
        );
        assert!(plan(&many(40, 10)).is_ok());
        assert_eq!(
            plan(&many(40, 11)).unwrap_err(),
            "The plan: it has 440 steps, 400 is the most. Send larger steps, with tasks inside them."
        );
    }

    #[test]
    fn a_move_needs_no_reason_and_a_part_says_its_state() {
        let read = changes(&json!([
            {"op": "move", "step": "a", "after": ["b"]},
            {"op": "move", "step": "a", "after": [], "reason": "It needs no dates"},
            {"op": "split", "step": "a", "reason": "r", "into": [
                {"id": "b", "name": "B", "size": 1, "state": "done"},
                {"id": "c", "name": "C", "size": 1}]}
        ]))
        .unwrap();
        assert_eq!(read[0].reason(), None);
        assert_eq!(read[1].reason(), Some("It needs no dates"));
        let Deed::Split { into, .. } = &read[2].deed else {
            panic!("a split")
        };
        let states: Vec<Begun> = into.iter().map(|part| part.state).collect();
        assert_eq!(states, [Begun::Done, Begun::No]);
        assert_eq!(
            refused(json!({"op": "split", "step": "a", "reason": "r", "into": [
                {"id": "b", "name": "B", "size": 1, "state": "dropped"},
                {"id": "c", "name": "C", "size": 1}]})),
            "Change 1 (split), part 1 (b): state is \"dropped\". Send todo, doing or done."
        );
    }

    #[test]
    fn a_plan_is_read_with_its_lines_and_what_is_null_is_not_there() {
        let given = plan(&json!({
            "title": " Export \n dates ", "replace": null, "ask": null,
            "features": [{"name": "날짜 읽기/쓰기", "after": null, "steps": [
                {"id": "a", "name": "ASP.NET dates", "size": 5.0, "state": "doing", "after": ["b", "b"],
                 "tasks": ["One", {"name": "Two", "done": true}]},
                {"id": "b", "name": "B", "size": 1, "state": null, "tasks": null}
            ]}]
        }))
        .unwrap();
        assert_eq!((given.title.as_str(), given.ask), ("Export dates", false));
        assert_eq!(given.replace, None);
        let [feature] = &given.features[..] else {
            panic!("one feature")
        };
        assert_eq!(feature.name, "날짜 읽기/쓰기");
        assert_eq!(feature.steps[0].size, 5);
        assert_eq!(feature.steps[0].after, ["b"]);
        assert_eq!(feature.steps[0].state, Begun::Doing);
        let tasks: Vec<_> = feature.steps[0]
            .tasks
            .iter()
            .map(|t| (t.name.as_str(), t.done))
            .collect();
        assert_eq!(tasks, [("One", false), ("Two", true)]);
        assert_eq!(feature.steps[1].state, Begun::No);
    }
}
