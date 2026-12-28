//! The facts and the LEMON inference rules of docs/extension.md section 9.4.
//!
//! `State` keeps what the rules need to know about one episode and takes its events one at a
//! time, in the order they were stored (`State::feed`), except that a change the command scan
//! stored (section 4.8) takes the place of its command (`Ev::place`): it is stored after newer
//! events, often after a check that ran after the command, and the check came after the change.
//! A transaction that stored a few events costs those events and not the whole episode
//! (`feed.rs` keeps the state between transactions). `derive` runs the same state over all the
//! events of an episode at once; both give the same steps for the same events. A step of a slot
//! (`investigating`, `editing-module`, the denial of an approval, the `fixed` or `broke` step of
//! a check result) is given again each time it changes and stored in place; `derive` keeps its
//! newest form. A stored step never changes its provenance.
//!
//! A command whose end no channel has reported yet (`Ev::pending`) is not read, and the events
//! after it wait for it, so that the rules always read an episode's events in that order and
//! never state a check before its outcome is known. Once the episode has ended (`Frame::closed`)
//! such a command is passed over.
use super::{Draft, KindBy, Provenance, classify::cut};
use crate::approval::waits::why_of;
use crate::coded::Coded;
use crate::journal::{CheckResult, check_result_of};
use anyhow::Result;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

/// An event as the rules read it.
#[derive(Debug, Clone)]
pub struct Ev {
    pub id: i64,
    pub at: i64,
    pub kind: String,
    pub summary: String,
    pub detail: Value,
    /// The tool call the event stands for (section 3.3), if any.
    pub call: Option<String>,
    /// A command whose end is still to come.
    pub pending: bool,
    /// When a command ended, when its call and its end were reported apart.
    pub ended: Option<i64>,
    /// Where the rules read the event among its episode's events: its ID, or for a change the
    /// command scan stored (section 4.8: an `edit` whose `detail.via` names a command of its
    /// episode stored before it) the ID of that command, so that the change comes right after
    /// its command and before what was stored after the command.
    pub place: i64,
}

impl Ev {
    pub fn new(id: i64, at: i64, kind: &str, summary: &str, detail: Value) -> Self {
        Self {
            id,
            at,
            kind: kind.to_owned(),
            summary: summary.to_owned(),
            detail,
            call: None,
            pending: false,
            ended: None,
            place: id,
        }
    }

    /// The order the rules read events in: by place, then as they were stored.
    pub fn key(&self) -> (i64, i64) {
        (self.place, self.id)
    }

    fn text(&self, key: &str) -> Option<&str> {
        self.detail.get(key).and_then(Value::as_str)
    }

    fn flag(&self, key: &str) -> bool {
        self.detail
            .get(key)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    }

    fn declined(&self) -> bool {
        self.flag("declined")
    }

    /// The call was refused because nobody answered, LEMON being away: no choice of the person.
    fn unanswered(&self) -> bool {
        self.flag("unanswered")
            && self
                .approval()
                .is_none_or(|(_, _, why)| why == Refusal::Expired)
    }

    /// A `read` whose request waits, or let nothing through: no file was read.
    fn not_read(&self) -> bool {
        self.flag("notRead")
    }

    /// When what the event tells of was known: a check fails, and a call is refused, when the call
    /// ends. That is after the answer that let it run, which the call waited for.
    fn known_at(&self) -> i64 {
        self.ended.map_or(self.at, |ended| ended.max(self.at))
    }

    /// The approval a declined call answers, as `load` found it: its ID, its title and who said
    /// no.
    fn approval(&self) -> Option<(&str, &str, Refusal)> {
        let found = self.detail.get(APPROVAL)?;
        Some((
            found.get("id")?.as_str()?,
            found.get("title")?.as_str()?,
            Refusal::of(
                found.get("state").and_then(Value::as_str).unwrap_or(""),
                found.get("by").and_then(Value::as_str),
                found.get("why").and_then(Value::as_str),
            ),
        ))
    }

    /// Whether that approval names this call, and not only its words.
    fn is_named(&self) -> bool {
        self.detail[APPROVAL]["named"] == true
    }

    /// Who refused a declined call that no approval of LEMON's answers, by what the agent says of
    /// it: only a report that names the person says that the person did it.
    fn refused_by(&self) -> RefusedBy {
        RefusedBy::of(self.text("declinedBy"))
    }

    /// The title of that approval as an argument of a sentence: with its code, so that it is said
    /// in the person's language inside it (section 6.13).
    fn approval_said(&self) -> Value {
        let found = self.detail.get(APPROVAL).unwrap_or(&Value::Null);
        said_or(found.get("said"), found.get("title"))
    }
}

/// The coded sentence `said`, else the plain `text`.
fn said_or(said: Option<&Value>, text: Option<&Value>) -> Value {
    said.filter(|v| v.is_object())
        .or(text)
        .cloned()
        .unwrap_or(Value::Null)
}

/// The detail key of the title of an approval event's approval (section 8.1), and the one of the
/// same title with its code.
const TITLE: &str = "_title";
const SAID: &str = "_said";
/// The detail key of who decided an approval event's approval (`person`, `rule`).
const BY: &str = "_by";
/// The detail key of why an approval event's approval ended without an answer
/// (`approval::waits::why_of`).
const WHY: &str = "_why";
/// The detail key of what the rule that decided it matches (section 8.4).
const MATCH: &str = "_match";
/// The detail key of that rule's ID.
const RULE: &str = "_rule";
/// The detail key that says the rule is no rule the person wrote: LEMON's own for read-only
/// commands, or a choice of the Tools picker (section 7.4).
const OWN: &str = "_own";
/// The detail key of the approval of a declined call.
const APPROVAL: &str = "_approval";

/// Why a request was not let through: only the first is the person's own decision.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refusal {
    /// The person declined it.
    Person,
    /// A LEMON rule declined it.
    Rule,
    /// Nobody answered before the session ended (section 8.6).
    Expired,
    /// It was withdrawn before anyone answered: its turn ended, or its call did (section 8.6).
    Withdrawn,
    /// It was withdrawn from LEMON because it was answered elsewhere (section 8.3).
    Elsewhere,
}

impl Refusal {
    fn of(state: &str, by: Option<&str>, why: Option<&str>) -> Refusal {
        match (state, by) {
            ("expired", _) => Refusal::Expired,
            ("cancelled", _) if why.is_some_and(|why| why != "elsewhere") => Refusal::Withdrawn,
            ("cancelled", _) => Refusal::Elsewhere,
            (_, Some("rule")) => Refusal::Rule,
            _ => Refusal::Person,
        }
    }

    /// The fact that states it, for the request `title`; `said` is the title as an argument. The
    /// person's own refusal keeps the plain one: the timeline words the request itself there.
    fn fact(self, title: &str, said: &Value, at: i64) -> Draft {
        let args = match self {
            Refusal::Person => json!({"title": title}),
            _ => json!({"title": said}),
        };
        match self {
            Refusal::Person => {
                fact("blocked", declined(title), at).coded("steps.fact.declined", args)
            }
            Refusal::Rule => fact("blocked", format!("Declined by rule: {title}"), at)
                .coded("steps.fact.declinedByRule", args),
            Refusal::Expired | Refusal::Withdrawn => {
                fact("blocked", format!("Not answered: {title}"), at)
                    .coded("steps.fact.expired", args)
            }
            Refusal::Elsewhere => fact("blocked", format!("Declined outside LEMON: {title}"), at)
                .coded("steps.fact.declinedElsewhere", args),
        }
    }
}

/// The title of a request as words for the middle of a sentence (`Run npm test`: `run npm test`),
/// those of the window (`steps.request.*` of its catalog). None for a title LEMON did not write.
fn request(title: &str) -> Option<String> {
    let after = |opens: &str| title.strip_prefix(opens);
    if let Some(host) = after("Allow network access to ") {
        return Some(format!("reach {host} over the network"));
    }
    if let Some(note) = after("Note assumption: ") {
        return Some(format!("note the assumption {note}"));
    }
    match title {
        "Allow network access" => return Some("use the network".to_owned()),
        "Allow extra permissions" => return Some("take extra permissions".to_owned()),
        "A request" => return Some("go ahead with its request".to_owned()),
        _ => {}
    }
    let (verb, rest) = title.split_once(' ')?;
    ["Run", "Use", "Edit", "Write", "Note"]
        .contains(&verb)
        .then(|| format!("{} {rest}", verb.to_lowercase()))
}

/// What the person's yes to the request `title` says, in the words of the window: exports and the
/// `lemonade` command write it too.
fn allowed(title: &str) -> String {
    request(title).map_or_else(
        || format!("You approved {title}"),
        |request| format!("You allowed it to {request}"),
    )
}

/// What the person's no to it says.
pub(super) fn declined(title: &str) -> String {
    request(title).map_or_else(
        || format!("You declined {title}"),
        |request| format!("You declined to {request}"),
    )
}

/// What the person gave a question an agent asked (section 10.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply<'a> {
    Words(&'a str),
    /// Codex marked the answer as a secret: it stands in no timeline.
    Secret,
    LeftToAgent,
}

impl<'a> Reply<'a> {
    /// The reply an `approval` event holds, with its question; none for the event of an approval.
    fn of(e: &'a Ev) -> Option<(&'a str, Reply<'a>)> {
        let reply = match e.text("answer") {
            Some(answer) => Reply::Words(answer),
            None if e.flag("secret") => Reply::Secret,
            None => Reply::LeftToAgent,
        };
        e.text("question").map(|question| (question, reply))
    }

    pub fn words(self) -> Option<&'a str> {
        match self {
            Reply::Words(answer) => Some(answer),
            _ => None,
        }
    }

    /// The sentence of the event and of its fact: both on one line and cut, since the event's
    /// detail has them whole.
    pub fn said(self, question: &str) -> Coded {
        let line = |text: &str| cut(&text.split_whitespace().collect::<Vec<_>>().join(" "), 140);
        let question = line(question);
        match self {
            Reply::Words(answer) => {
                let answer = line(answer);
                crate::coded!(
                    "steps.fact.answered",
                    json!({"question": question, "answer": answer}),
                    format!("You answered \"{question}\": {answer}")
                )
            }
            Reply::Secret => crate::coded!(
                "steps.fact.answeredSecret",
                json!({"question": question}),
                format!("You answered \"{question}\" (secret)")
            ),
            Reply::LeftToAgent => crate::coded!(
                "steps.fact.leftToAgent",
                json!({"question": question}),
                format!("You let the agent decide: {question}")
            ),
        }
    }
}

/// The codes of the facts that say what became of a request or of a refused call. Such a fact is
/// never the reason of the edit that came after it (`store::reason_of`).
pub(super) const ANSWERS: [&str; 14] = [
    "steps.fact.approved",
    "steps.fact.allowedByRule",
    "steps.fact.declined",
    "steps.fact.declinedByRule",
    "steps.fact.declinedElsewhere",
    "steps.fact.expired",
    "steps.fact.notAnswered",
    "steps.fact.refusedRun",
    "steps.fact.refusedUse",
    "steps.fact.notAllowedRun",
    "steps.fact.notAllowedUse",
    "steps.fact.answered",
    "steps.fact.answeredSecret",
    "steps.fact.leftToAgent",
];

/// Who refused a call that no approval of LEMON's answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RefusedBy {
    /// The person, asked by the agent itself.
    Person,
    /// The agent, by its settings or a hook, with nobody asked.
    Agent,
    /// The report does not say.
    Unknown,
}

impl RefusedBy {
    /// Reads the source an agent names: Claude Code's `user_reject` and `user_abort` are the
    /// person's own no; its other `user_…` sources are of calls the person let through.
    pub(super) fn of(source: Option<&str>) -> RefusedBy {
        match source {
            Some("user_reject" | "user_abort") => RefusedBy::Person,
            Some(source) if !source.starts_with("user_") => RefusedBy::Agent,
            _ => RefusedBy::Unknown,
        }
    }
}

/// The fact of a refused call that no approval of LEMON's answers: `title` is the call's
/// (`call_title`), `command` or `tool` what it would have run or used.
fn refused(e: &Ev, title: &str, agent: Option<&'static str>) -> Draft {
    let by = match (e.refused_by(), agent) {
        (RefusedBy::Person, _) => {
            return fact("blocked", declined(title), e.known_at())
                .coded("steps.fact.declined", json!({"title": title}));
        }
        (RefusedBy::Agent, Some(agent)) => Some(agent),
        _ => None,
    };
    let command = call_command(e).map(|c| cut(c, 130));
    let tool = e.text("name").unwrap_or("a tool");
    match (by, command) {
        (Some(agent), Some(command)) => {
            let text = format!("{agent} did not allow it to run {command}");
            fact("blocked", text, e.known_at()).coded(
                "steps.fact.refusedRun",
                json!({"agent": agent, "command": command}),
            )
        }
        (Some(agent), None) => {
            let text = format!("{agent} did not allow it to use {tool}");
            fact("blocked", text, e.known_at()).coded(
                "steps.fact.refusedUse",
                json!({"agent": agent, "tool": tool}),
            )
        }
        (None, Some(command)) => {
            let text = format!("It was not allowed to run {command}");
            fact("blocked", text, e.known_at())
                .coded("steps.fact.notAllowedRun", json!({"command": command}))
        }
        (None, None) => {
            let text = format!("It was not allowed to use {tool}");
            fact("blocked", text, e.known_at())
                .coded("steps.fact.notAllowedUse", json!({"tool": tool}))
        }
    }
}

/// What the rules need to know about the episode besides its events.
#[derive(Debug, Clone, Default)]
pub struct Frame {
    /// When the episode ended by its record, once it stopped running. The ends its events mark
    /// (`Stop`, an end or an interrupt, a final message) are read with the events.
    pub end: Option<i64>,
    /// The start of the session's next episode. It is the end of a turn that went on after the one
    /// above: the process of its agent was killed, and the conversation opened again.
    pub next: Option<i64>,
    /// The first prompt of the session: it is the person's task, not a message to the agent.
    pub first_prompt: Option<i64>,
    /// The episode has ended by its record: a command still waiting for its end is passed over.
    pub closed: bool,
    /// The session has ended: nobody tells the end of a command that still waits for it.
    pub over: bool,
    /// The person wrote into the running turn: it goes on in the session's next episode
    /// (`store::next_episode`), and the last one says at its end what is not verified.
    pub goes_on: bool,
    /// What the earlier episodes of the turn left unchecked, for one that has no edit of its own.
    pub before: Option<Unchecked>,
    /// The agent of the session by its name, for a call it refused itself.
    pub agent: Option<&'static str>,
}

/// The newest edit of some episodes when no check told a result after it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Unchecked {
    pub at: i64,
    /// A check ran after it and nobody told its result.
    pub untold: bool,
    /// A check after it still runs.
    pub running: bool,
}

const SOURCE: &str = "event";

/// A command as a check is identified: the leading `cd <dir> &&` and `NAME=value` words removed,
/// whitespace collapsed (section 4.4).
pub fn normalize_check(command: &str) -> String {
    let mut rest = command.trim();
    loop {
        if let Some(after) = rest
            .strip_prefix("cd ")
            .or_else(|| rest.strip_prefix("cd\t"))
            && let Some(at) = after.find("&&")
        {
            rest = after[at + 2..].trim_start();
            continue;
        }
        let first = rest.split_whitespace().next().unwrap_or("");
        let assignment = first.find('=').is_some_and(|eq| {
            eq > 0
                && first[..eq]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
                && !first.as_bytes()[0].is_ascii_digit()
        });
        if assignment && first.len() < rest.len() {
            rest = rest[first.len()..].trim_start();
            continue;
        }
        break;
    }
    rest.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The module of a path: its folder (the module tree of the flow index, section 12.2, is not
/// known to the journal; the folder is its closest stand-in). Empty for a file at the root and
/// for the tree itself (`.`, a search over the whole project).
pub(super) fn module_of(path: &str) -> String {
    match path.rsplit_once('/') {
        Some((folder, _)) if !folder.is_empty() => folder.to_owned(),
        _ => String::new(),
    }
}

/// The slot of the `editing-module` step of a module.
pub(super) fn editing_slot(module: &str) -> String {
    format!("editing:{module}")
}

fn paths_word(paths: &[String]) -> String {
    paths.iter().take(2).cloned().collect::<Vec<_>>().join(", ")
}

fn files_en(count: usize) -> String {
    if count == 1 {
        "1 file".to_owned()
    } else {
        format!("{count} files")
    }
}

fn path_of(e: &Ev) -> Option<String> {
    e.text("path").map(str::to_owned).or_else(|| {
        e.detail
            .get("paths")
            .and_then(Value::as_array)
            .and_then(|p| p.first())
            .and_then(Value::as_str)
            .map(str::to_owned)
    })
}

fn read_paths(e: &Ev) -> Vec<String> {
    e.detail
        .get("paths")
        .and_then(Value::as_array)
        .map(|p| {
            p.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// The check of a command that holds one, whatever else it does.
fn check_name(e: &Ev) -> String {
    let by_output = e.text("result").is_some();
    normalize_check(crate::journal::check_named(
        e.text("command").unwrap_or(""),
        by_output,
    ))
}

fn is_check(e: &Ev) -> bool {
    e.kind == "command"
        && !e.declined()
        && (e.flag("check") || e.text("command").is_some_and(crate::journal::is_check))
}

fn check_failed(e: &Ev) -> bool {
    check_result_of(&e.detail) == CheckResult::Failed
}

/// A check that ran and whose result nobody told (section 3.3).
fn untold(e: &Ev) -> bool {
    check_result_of(&e.detail) == CheckResult::Untold
}

/// The slot of the fact of a check whose result nobody told: when a channel tells it later, the
/// step says it in the same place (`feed.rs`).
pub fn told_slot(event: i64) -> String {
    format!("told:{event}")
}

/// The tool a call event stands for, to tell "another call of the same tool".
fn tool_of(e: &Ev) -> Option<String> {
    match e.kind.as_str() {
        "command" => Some("Bash".to_owned()),
        "tool" => e.text("name").map(str::to_owned),
        "edit" => Some("Edit".to_owned()),
        "read" => Some("Read".to_owned()),
        _ => None,
    }
}

/// What the rules read of an event, in one value: two forms of an event with the same value give
/// the same steps. `feed.rs` compares it to tell a change that matters from one that does not
/// (an output filled in, a version found).
pub fn reads(e: &Ev) -> Value {
    let own_title = |e: &Ev| (e.declined() && e.approval().is_none()).then(|| e.summary.clone());
    let read = match e.kind.as_str() {
        "command" => {
            let check = is_check(e);
            json!([
                check,
                check.then(|| check_name(e)),
                check && check_failed(e),
                (check && check_failed(e)).then(|| e.detail.get("exitCode").cloned()),
                check && untold(e),
                e.declined(),
                e.unanswered(),
                e.text("declinedBy"),
                (check || e.declined()).then_some(e.ended),
                e.detail.get(APPROVAL),
                own_title(e)
            ])
        }
        "tool" => json!([
            e.text("name"),
            e.declined(),
            e.unanswered(),
            e.text("declinedBy"),
            e.detail.get(APPROVAL),
            own_title(e)
        ]),
        "edit" => json!([path_of(e)]),
        "read" => json!([
            (!e.not_read()).then(|| read_paths(e)),
            e.declined(),
            e.unanswered(),
            e.text("declinedBy"),
            e.detail.get(APPROVAL),
            own_title(e)
        ]),
        "prompt" => json!([e.text("via"), first_line(e.text("text").unwrap_or(""), 140)]),
        "session" => json!([
            e.text("phase"),
            e.summary.starts_with("Session stop"),
            e.text("reason")
        ]),
        "commit" => json!([
            first_line(e.text("subject").unwrap_or(&e.summary), 140),
            e.text("during")
        ]),
        "revert" => json!([first_line(e.text("target").unwrap_or(&e.summary), 140)]),
        "approval" => json!([
            e.text("approval"),
            e.text("phase"),
            e.text("decision"),
            e.text(TITLE).unwrap_or(&e.summary),
            e.text(BY),
            e.detail.get(MATCH),
            e.text("question"),
            e.text("answer")
        ]),
        "message" => json!([e.text("phase") == Some("final")]),
        _ => Value::Null,
    };
    json!([e.kind, e.at, read])
}

fn inference(kind: &'static str, text: String, rule: &str, at: i64) -> Draft {
    Draft::new(
        kind,
        text,
        Provenance::Inference,
        &format!("rule:{rule}"),
        at,
    )
    .by(KindBy::Lemon)
}

fn fact(kind: &'static str, text: String, at: i64) -> Draft {
    Draft::new(kind, text, Provenance::Fact, SOURCE, at).by(KindBy::Lemon)
}

fn first_line(text: &str, max: usize) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    cut(line, max)
}

/// The newest result of a check (`fixed`, `broke`).
#[derive(Debug, Clone)]
struct LastCheck {
    /// The command as `normalize_check` writes it.
    command: String,
    passed: bool,
    event: i64,
    /// The number of edits before it.
    edits_before: usize,
}

/// The edits of one module (`editing-module`).
#[derive(Debug, Clone)]
struct Module {
    name: String,
    ids: Vec<i64>,
    files: Vec<String>,
    at: i64,
}

/// What a call does and to what, to tell another way to the same end from the next thing on the
/// agent's list (`retry-after-deny`).
#[derive(Debug, Clone, Default)]
struct About {
    /// The command, whole: the same one asked for again is no other way.
    whole: Option<String>,
    /// The program of a command, with its subcommand (`git push`).
    does: Option<String>,
    /// The files, folders and hosts it names.
    to: HashSet<String>,
}

impl About {
    fn of(e: &Ev) -> About {
        if e.kind == "command" {
            return About::command(&normalize_check(e.text("command").unwrap_or("")));
        }
        About {
            whole: None,
            does: None,
            to: path_of(e).into_iter().chain(read_paths(e)).collect(),
        }
    }

    fn command(command: &str) -> About {
        let border = |c: char| c.is_whitespace() || "\"'`;|&<>()=".contains(c);
        let mut words = command.split_whitespace();
        let program = words.next().unwrap_or("");
        // `git push`, `npm install`: a program with subcommands does as many things. A flag or a
        // file is none.
        let sub = words
            .next()
            .filter(|w| w.chars().all(|c| c.is_ascii_lowercase() || c == '-'))
            .filter(|w| !w.starts_with('-'));
        let to = command
            .split(border)
            .skip(1)
            .filter(|word| !word.starts_with('-') && word.contains(['/', '.']))
            .filter(|word| word.contains(char::is_alphabetic))
            .map(|word| match word.split_once("://") {
                // Another address of the same host is the same source.
                Some((_, rest)) => rest.split(['/', ':']).next().unwrap_or(rest).to_owned(),
                None => word
                    .trim_start_matches("./")
                    .trim_end_matches('/')
                    .to_owned(),
            })
            .filter(|word| !word.is_empty())
            .collect();
        About {
            whole: Some(command.to_owned()),
            does: (!program.is_empty())
                .then(|| sub.map_or_else(|| program.to_owned(), |sub| format!("{program} {sub}"))),
            to,
        }
    }

    /// Whether another call of the same tool does the same, or names the same target. One that is
    /// no command and names no target can only be told by its tool.
    fn like(&self, other: &About) -> bool {
        if self.whole.is_some() && self.whole == other.whole {
            return false;
        }
        match (&self.does, &other.does) {
            (Some(one), Some(two)) if one == two => true,
            (None, None) if self.to.is_empty() || other.to.is_empty() => true,
            _ => !self.to.is_disjoint(&other.to),
        }
    }
}

/// A declined call that no other way to its end followed yet (`retry-after-deny`).
#[derive(Debug, Clone)]
struct Declined {
    id: i64,
    tool: String,
    about: About,
    title: String,
    /// The title as an argument.
    said: Value,
    /// The person declined it.
    person: bool,
}

/// A request that let nothing through, by the approval's event, the declined calls that answer
/// it, or both, whichever is read first: the event can stand behind a command that still runs.
#[derive(Debug, Clone)]
struct Denied {
    approval: Option<String>,
    /// The agent's ID of the call that asked, when the request names it.
    call: Option<String>,
    event: Option<i64>,
    at: i64,
    title: String,
    said: Value,
    why: Refusal,
    calls: Vec<i64>,
    /// What the call would have run, when LEMON's own tool refused it for want of an answer.
    unanswered: Option<String>,
}

impl Denied {
    /// Whether this is the request of `approval`, or, for one that nobody answered, of `call`:
    /// the call can be refused before LEMON ends its approval, and does not name it then.
    fn is(&self, approval: Option<&str>, call: Option<&str>, why: Refusal) -> bool {
        let expired = why == Refusal::Expired && self.why == Refusal::Expired;
        (approval.is_some() && self.approval.as_deref() == approval)
            || (expired && call.is_some() && self.call.as_deref() == call)
    }

    /// `You declined to <request>`, or who or what else declined it (`Refusal::fact`, and
    /// `not_answered` once the call says so), resting on the approval's event and the declined
    /// calls of it, which belong to this step (section 9.4).
    /// Its slot keeps one step per approval when a call is reported after the approval was
    /// decided.
    fn draft(&self) -> Draft {
        let mut events = self.calls.clone();
        events.extend(self.event);
        events.sort_unstable();
        let mut draft = match &self.unanswered {
            Some(what) => not_answered(what, self.at),
            None => self.why.fact(&self.title, &self.said, self.at),
        }
        .with_events(events);
        draft.slot = match (self.why, &self.call, &self.approval) {
            (Refusal::Expired, Some(call), _) => Some(format!("call:{call}")),
            (_, _, Some(approval)) => Some(format!("approval:{approval}")),
            _ => None,
        };
        draft.owns = self.calls.clone();
        draft
    }
}

/// What the rules know about one episode after the events fed so far.
#[derive(Debug, Clone, Default)]
pub struct State {
    /// `fixed` and `broke`: the edits with a path since the oldest result a check compares with
    /// (`edits[i]` is edit number `edits_base + i`), how many there were, and the newest result
    /// of each check.
    edits: VecDeque<(i64, String)>,
    edits_base: usize,
    edit_count: usize,
    checks: BTreeMap<String, LastCheck>,
    /// `verified` and `unverified`: the newest edit and whether a check ran after it.
    newest_edit: Option<(i64, i64)>,
    check_after_edit: bool,
    /// A check whose result nobody told ran after it.
    untold_after_edit: bool,
    /// The checks after it that still ran when the episode ended (`pass_over`).
    running_after_edit: HashSet<i64>,
    /// `investigating`: the reads before the episode's first edit.
    edited: bool,
    reads: usize,
    read_ids: VecDeque<i64>,
    read_at: i64,
    read_files: HashSet<String>,
    read_modules: Vec<(String, usize)>,
    /// `editing-module`.
    modules: Vec<Module>,
    /// `retry-after-deny`.
    declined: Vec<Declined>,
    /// The requests that let nothing through.
    denied: Vec<Denied>,
    /// The rules of the person that let a call through in this episode.
    allowed: HashSet<String>,
    /// The ends the events mark, in the order they were read.
    marks: Vec<i64>,
}

impl State {
    /// Reads one event, the next in the order of `Ev::key`, and adds the steps it gives to `out`.
    pub fn feed(&mut self, e: &Ev, frame: &Frame, out: &mut Vec<Draft>) {
        match e.kind.as_str() {
            "edit" => self.edit(e, out),
            "command" if is_check(e) => self.check(e, out),
            "read" if !e.not_read() => self.read(e, out),
            _ => {}
        }
        self.retry(e, out);
        self.fact(e, frame, out);
        let marks = match e.kind.as_str() {
            "session" => matches!(e.text("phase"), Some("stop" | "end" | "interrupted")),
            "message" => e.text("phase") == Some("final"),
            _ => false,
        };
        if marks {
            self.marks.push(e.at);
        }
    }

    /// A command that still waits for its end in an episode that has ended (the person wrote while
    /// it ran) is not read, but a check among them runs after the newest edit: what it verifies is
    /// known when it ends.
    pub fn pass_over(&mut self, e: &Ev) {
        if is_check(e) {
            self.running_after_edit.insert(e.id);
        }
    }

    /// `unverified`: the episode ended with edits and no check after the newest edit. The step's
    /// time is the earliest end after that edit, the frame's or one the events mark, so that it
    /// does not move when a later end is read. It lists no event: it says what did not happen
    /// after the edit, like the check badge beside it, so it is never the step of the edit, the
    /// newest work step that lists it (section 6.9).
    /// A check that ran after that edit and whose result nobody told verifies nothing either, and
    /// the sentence says that one ran. While such a check still runs nothing is said: its end
    /// decides, or the end of the session. Nor is anything said of an episode that ended with a
    /// message the person wrote into the running turn: the agent may check in the next one, and the
    /// last episode of the turn says what the turn left unchecked (`Frame::before`).
    pub fn unverified(&self, frame: &Frame) -> Option<Draft> {
        if frame.goes_on {
            return None;
        }
        let left = self.unchecked().or_else(|| {
            let before = frame.before.filter(|_| self.asks_before())?;
            Some(Unchecked {
                at: before.at,
                untold: before.untold || self.untold_after_edit,
                running: before.running || !self.running_after_edit.is_empty(),
            })
        })?;
        let (at, running) = (left.at, left.running);
        if running && !frame.over {
            return None;
        }
        let end = frame
            .end
            .iter()
            .chain(&frame.next)
            .chain(&self.marks)
            .copied()
            .filter(|end| *end >= at)
            .min()?;
        let not = |text: &str| inference("next", text.to_owned(), "unverified", end);
        Some(if left.untold || running {
            not("Not verified: the result of the last check was not told")
                .coded("steps.unverifiedUntold", json!({}))
        } else {
            not("Not verified: no check ran after the last edit")
                .coded("steps.unverified", json!({}))
        })
    }

    /// The newest edit read so far, when no check told a result after it.
    fn unchecked(&self) -> Option<Unchecked> {
        let (_, at) = self.newest_edit.filter(|_| !self.check_after_edit)?;
        Some(Unchecked {
            at,
            untold: self.untold_after_edit,
            running: !self.running_after_edit.is_empty(),
        })
    }

    /// Whether the episode has neither an edit nor a check of its own: what it left unchecked is then
    /// what the turn's earlier episodes did (`Frame::before`).
    pub fn asks_before(&self) -> bool {
        self.newest_edit.is_none() && !self.check_after_edit
    }

    /// Drops the edits no check compares with any more.
    fn trim_edits(&mut self) {
        let keep = self
            .checks
            .values()
            .map(|c| c.edits_before)
            .min()
            .unwrap_or(self.edit_count);
        while self.edits_base < keep && self.edits.pop_front().is_some() {
            self.edits_base += 1;
        }
    }

    fn edit(&mut self, e: &Ev, out: &mut Vec<Draft>) {
        let path = path_of(e);
        if let Some(path) = &path {
            self.edits.push_back((e.id, path.clone()));
            self.edit_count += 1;
            self.trim_edits();
        }
        self.newest_edit = Some((e.id, e.at));
        self.check_after_edit = false;
        self.untold_after_edit = false;
        self.running_after_edit.clear();
        if !self.edited {
            // The investigation ends with the first edit; its step stays as it is.
            self.edited = true;
            self.read_ids.clear();
            self.read_files.clear();
            self.read_modules.clear();
        }
        let Some(path) = path else { return };
        let name = module_of(&path);
        let index = match self.modules.iter().position(|m| m.name == name) {
            Some(i) => i,
            None => {
                self.modules.push(Module {
                    name,
                    ids: Vec::new(),
                    files: Vec::new(),
                    at: e.at,
                });
                self.modules.len() - 1
            }
        };
        let module = &mut self.modules[index];
        module.ids.push(e.id);
        module.at = e.at;
        if !module.files.contains(&path) {
            module.files.push(path);
        }
        if module.ids.len() < 2 {
            return;
        }
        let count = module.files.len();
        let mut draft = if module.name.is_empty() {
            let text = format!("Changing the project root ({})", files_en(count));
            inference("progress", text, "editing-module", module.at)
                .coded("steps.editing.root", json!({"count": count}))
        } else {
            let text = format!("Changing {} ({})", module.name, files_en(count));
            inference("progress", text, "editing-module", module.at).coded(
                "steps.editing",
                json!({"module": module.name, "count": count}),
            )
        };
        draft.slot = Some(editing_slot(&module.name));
        out.push(draft.with_events(module.ids.clone()));
    }

    fn check(&mut self, e: &Ev, out: &mut Vec<Draft>) {
        self.running_after_edit.remove(&e.id);
        if untold(e) {
            // Neither fixed nor broken nor verified by it: the result before it stands.
            self.untold_after_edit = true;
            return;
        }
        let check = check_name(e);
        let passed = !check_failed(e);
        // `verified`: a check ran after the episode's newest edit, so `unverified` does not
        // fire. A pass stores no line of its own: the fact `<check> passed` of the same event
        // states it, and two lines for one pass would say the same thing twice (section 9.4).
        self.check_after_edit = true;
        let last = self.checks.get(crate::journal::checked(&check));
        // A pass that only a filter reported says nothing of a check that failed before it.
        if last.is_some_and(|last| {
            !crate::journal::replaces((&check, !passed), (&last.command, !last.passed))
        }) {
            return;
        }
        // `fixed` and `broke`: the same check gave the other result before, with edits between.
        if let Some(prev) = last {
            let from = prev.edits_before.saturating_sub(self.edits_base);
            let since: Vec<&(i64, String)> = self.edits.iter().skip(from).collect();
            if !since.is_empty() && prev.passed != passed {
                let mut paths: Vec<String> = Vec::new();
                for (_, p) in &since {
                    if !paths.contains(p) {
                        paths.push(p.clone());
                    }
                }
                let mut events_of = vec![prev.event];
                events_of.extend(since.iter().map(|(id, _)| *id));
                events_of.push(e.id);
                let shown = cut(&check, 100);
                let (n, list) = (paths.len(), paths_word(&paths));
                let draft = if passed {
                    inference(
                        "fixed",
                        format!(
                            "Fixed: {shown} passes after editing {} ({list})",
                            files_en(n)
                        ),
                        "fixed",
                        e.known_at(),
                    )
                    .coded(
                        "steps.fixed",
                        json!({"check": shown, "count": n, "paths": list}),
                    )
                } else {
                    inference(
                        "blocked",
                        format!("{shown} now fails after editing {list}"),
                        "broke",
                        e.known_at(),
                    )
                    .coded("steps.broke", json!({"check": shown, "paths": list}))
                };
                // One step per result: a change the scan stores after this check, in the place of
                // a command that ran before it, names its file in this same step.
                let mut draft = draft.with_events(events_of);
                draft.slot = Some(format!("check:{}", e.id));
                out.push(draft);
            }
        }
        self.checks.insert(
            crate::journal::checked(&check).to_owned(),
            LastCheck {
                command: check.clone(),
                passed,
                event: e.id,
                edits_before: self.edit_count,
            },
        );
        self.trim_edits();
    }

    /// `investigating`: three or more reads and no edit since the episode's instruction.
    fn read(&mut self, e: &Ev, out: &mut Vec<Draft>) {
        if self.edited {
            return;
        }
        self.reads += 1;
        self.read_ids.push_back(e.id);
        if self.read_ids.len() > 50 {
            self.read_ids.pop_front();
        }
        self.read_at = e.at;
        for path in read_paths(e) {
            let module = module_of(&path);
            match self.read_modules.iter_mut().find(|(m, _)| *m == module) {
                Some((_, n)) => *n += 1,
                None => self.read_modules.push((module, 1)),
            }
            self.read_files.insert(path);
        }
        if self.reads < 3 {
            return;
        }
        // The module with most reads; the first one wins a tie.
        let mut best: Option<&(String, usize)> = None;
        for m in &self.read_modules {
            if best.is_none_or(|b| m.1 > b.1) {
                best = Some(m);
            }
        }
        let module = best.map(|(m, _)| m.clone()).unwrap_or_default();
        let count = self.read_files.len();
        let mut draft = if module.is_empty() {
            let text = format!("Looking through the project root ({})", files_en(count));
            inference("progress", text, "investigating", self.read_at)
                .coded("steps.investigating.root", json!({"count": count}))
        } else {
            let text = format!("Looking through {module} ({})", files_en(count));
            inference("progress", text, "investigating", self.read_at).coded(
                "steps.investigating",
                json!({"module": module, "count": count}),
            )
        };
        draft.slot = Some("investigating".to_owned());
        out.push(draft.with_events(self.read_ids.iter().copied().collect()));
    }

    /// `retry-after-deny`: a declined call followed by another call of the same tool that does the
    /// same or names the same target (`About::like`): the next thing on the agent's list is no
    /// other way. The title is the approval's when the person declined it in LEMON (section 8.1).
    fn retry(&mut self, e: &Ev, out: &mut Vec<Draft>) {
        let Some(tool) = tool_of(e) else { return };
        let about = About::of(e);
        let mut i = 0;
        while i < self.declined.len() {
            if self.declined[i].tool != tool || !self.declined[i].about.like(&about) {
                i += 1;
                continue;
            }
            let declined = self.declined.remove(i);
            let title = declined.title;
            let draft = if declined.person {
                inference(
                    "decision",
                    format!("Tried another way after you declined {title}"),
                    "retry-after-deny",
                    e.at,
                )
                .coded("steps.retry", json!({"title": title}))
            } else {
                inference(
                    "decision",
                    format!("Tried another way after a request was not allowed: {title}"),
                    "retry-after-deny",
                    e.at,
                )
                .coded("steps.retryNotAllowed", json!({"title": declined.said}))
            };
            out.push(draft.with_events(vec![declined.id, e.id]));
        }
        if e.declined() && !e.unanswered() {
            let (title, said, person) = match e.approval() {
                Some((_, title, why)) => {
                    (cut(title, 140), e.approval_said(), why == Refusal::Person)
                }
                None => {
                    let title = cut(&call_title(e), 140);
                    let person = e.refused_by() == RefusedBy::Person;
                    (title.clone(), call_said(e, &title), person)
                }
            };
            self.declined.push(Declined {
                id: e.id,
                tool,
                about,
                title,
                said,
                person,
            });
        }
    }

    /// The request of `approval`, or of `call` (`Denied::is`): the one known already, else `new`.
    fn denied_of(
        &mut self,
        approval: Option<&str>,
        call: Option<&str>,
        why: Refusal,
        new: impl FnOnce() -> Denied,
    ) -> &mut Denied {
        let known = self.denied.iter().position(|d| d.is(approval, call, why));
        let at = known.unwrap_or(self.denied.len());
        if known.is_none() {
            self.denied.push(new());
        }
        &mut self.denied[at]
    }

    /// The facts of section 9.4: what the person decided, said and stopped, and what the checks
    /// and commits showed.
    fn fact(&mut self, e: &Ev, frame: &Frame, out: &mut Vec<Draft>) {
        match e.kind.as_str() {
            // The denial of its approval states it, and the call belongs to its step.
            "command" | "tool" | "read"
                if e.declined() && (e.approval().is_some() || e.unanswered()) =>
            {
                let unanswered = e.unanswered().then(|| call_name(e));
                let (approval, title, why) = e
                    .approval()
                    .map_or((None, "", Refusal::Expired), |(id, title, why)| {
                        (Some(id), title, why)
                    });
                // A request that names no call has its own slot, whichever of the two is read first.
                let named = approval.is_none() || e.is_named();
                let denied = self.denied_of(approval, e.call.as_deref(), why, || Denied {
                    approval: approval.map(str::to_owned),
                    call: e.call.clone().filter(|_| named),
                    event: None,
                    at: e.known_at(),
                    title: cut(title, 140),
                    said: e.approval_said(),
                    why,
                    calls: Vec::new(),
                    unanswered: None,
                });
                if !denied.calls.contains(&e.id) {
                    denied.calls.push(e.id);
                    denied.unanswered = denied.unanswered.take().or(unanswered);
                    out.push(denied.draft());
                }
            }
            "command" | "tool" | "read" if e.declined() => {
                let title = cut(&call_title(e), 140);
                out.push(refused(e, &title, frame.agent).with_events(vec![e.id]));
            }
            "command" if is_check(e) => {
                let check = cut(&check_name(e), 100);
                // The code of a command that does more is not the one of its check.
                let own = e.text("result").is_none();
                let exit = e.detail.get("exitCode").and_then(Value::as_i64);
                let exit = exit.filter(|_| own);
                let draft = if untold(e) {
                    let text = format!("{check} ran, its result was not told");
                    let mut draft = fact("verify", text, e.known_at())
                        .coded("steps.fact.untold", json!({"check": check}));
                    draft.slot = Some(told_slot(e.id));
                    draft
                } else if check_failed(e) {
                    match exit {
                        Some(code) => fact(
                            "verify",
                            format!("{check} failed (exit {code})"),
                            e.known_at(),
                        )
                        .coded("steps.fact.failed", json!({"check": check, "exit": code})),
                        None => fact("verify", format!("{check} failed"), e.known_at())
                            .coded("steps.fact.failedNoExit", json!({"check": check})),
                    }
                } else {
                    fact("verify", format!("{check} passed"), e.known_at())
                        .coded("steps.fact.passed", json!({"check": check}))
                };
                out.push(draft.with_events(vec![e.id]));
            }
            "prompt" => {
                let via = e.text("via").unwrap_or("");
                if matches!(via, "steer" | "lemon" | "resume") && frame.first_prompt != Some(e.id) {
                    let said = first_line(e.text("text").unwrap_or(""), 140);
                    if !said.is_empty() {
                        // A code Run's own retry is LEMON's words, not the person's (N3-P2-22).
                        let draft = if e.text("by") == Some("lemon") {
                            fact("progress", format!("LEMON asked again: {said}"), e.at)
                                .coded("steps.fact.lemonAsked", json!({"text": said}))
                        } else {
                            fact("progress", format!("You said: {said}"), e.at)
                                .coded("steps.fact.said", json!({"text": said}))
                        };
                        out.push(draft.with_events(vec![e.id]));
                    }
                }
            }
            "commit" => {
                let subject = first_line(e.text("subject").unwrap_or(&e.summary), 140);
                let draft = match e.text("during") {
                    // The command does not say that it commits, and the person can have done so
                    // while it ran (`journal/relink.rs`).
                    Some(command) => inference(
                        "progress",
                        format!("Commit made while {command} ran: {subject}"),
                        "commit-during",
                        e.at,
                    )
                    .coded(
                        "steps.committedDuring",
                        json!({"command": command, "subject": subject}),
                    ),
                    None => fact("progress", format!("Committed {subject}"), e.at)
                        .coded("steps.fact.committed", json!({"subject": subject})),
                };
                out.push(draft.with_events(vec![e.id]));
            }
            "revert" => {
                let target = first_line(e.text("target").unwrap_or(&e.summary), 140);
                out.push(
                    fact("progress", format!("Undid {target}"), e.at)
                        .coded("steps.fact.reverted", json!({"target": target}))
                        .with_events(vec![e.id]),
                );
            }
            // Only a pause, stop or interrupt the person asked for is theirs: one LEMON made itself (a Run
            // that ended its agents) names its `reason` and is no fact of the person (section 7.1).
            "session" if e.text("reason").is_none() => match e.text("phase") {
                Some("paused") => out.push(
                    fact("progress", "Paused by you".to_owned(), e.at)
                        .coded("steps.fact.paused", json!({}))
                        .with_events(vec![e.id]),
                ),
                // The session goes on: only the turn ended.
                Some("interrupted") => out.push(
                    fact("progress", "You stopped this reply".to_owned(), e.at)
                        .coded("steps.fact.turnStopped", json!({}))
                        .with_events(vec![e.id]),
                ),
                Some("stop") if e.summary.starts_with("Session stop") => out.push(
                    fact("blocked", "Stopped by you".to_owned(), e.at)
                        .coded("steps.fact.stopped", json!({}))
                        .with_events(vec![e.id]),
                ),
                _ => {}
            },
            "approval" => {
                if let Some((question, reply)) = Reply::of(e) {
                    let said = reply.said(question);
                    let mut draft =
                        fact("progress", said.text.clone(), e.at).with_events(vec![e.id]);
                    draft.text_code = Some(said);
                    out.push(draft);
                    return;
                }
                let decision = e.text("decision").unwrap_or("");
                let title = cut(e.text(TITLE).unwrap_or(&e.summary), 140);
                let decided = e.text("phase") == Some("decided");
                // What a rule decided is not the person's answer (section 8.4).
                let by = e.text(BY);
                let refused = match e.text("phase") {
                    Some("decided") if decision.starts_with("deny") => {
                        Some(Refusal::of("denied", by, None))
                    }
                    Some(ended @ ("expired" | "cancelled")) => {
                        Some(Refusal::of(ended, by, e.text(WHY)))
                    }
                    _ => None,
                };
                if decided && decision.starts_with("allow") {
                    let draft = if by == Some("rule") {
                        // The rules LEMON brings itself (read-only commands, its own notes) and
                        // the choices of the Tools picker make no row: the call's own says what
                        // was done.
                        let Some(matched) = e.detail.get(MATCH).filter(|_| !e.flag(OWN)) else {
                            return;
                        };
                        // A rule of the person makes one row an episode, not one a call.
                        if let Some(rule) = e.text(RULE)
                            && !self.allowed.insert(rule.to_owned())
                        {
                            return;
                        }
                        // The words of a command, or the coded name of any other rule.
                        let text = matched
                            .as_str()
                            .or_else(|| matched["text"].as_str())
                            .unwrap_or("");
                        fact("progress", format!("Allowed by rule: {text}"), e.at)
                            .coded("steps.fact.allowedByRule", json!({"match": matched}))
                    } else {
                        fact("progress", allowed(&title), e.at)
                            .coded("steps.fact.approved", json!({"title": title}))
                    };
                    out.push(draft.with_events(vec![e.id]));
                } else if let Some(why) = refused {
                    let approval = e.text("approval").unwrap_or("");
                    let said = said_or(e.detail.get(SAID), e.detail.get(TITLE));
                    let denied =
                        self.denied_of(Some(approval), e.call.as_deref(), why, || Denied {
                            approval: None,
                            call: e.call.clone(),
                            event: None,
                            at: e.at,
                            title: String::new(),
                            said: Value::Null,
                            why,
                            calls: Vec::new(),
                            unanswered: None,
                        });
                    denied.approval = Some(approval.to_owned());
                    denied.event = Some(e.id);
                    denied.at = e.at;
                    denied.title = title;
                    denied.said = said;
                    // One answered elsewhere may have been allowed there, and one withdrawn asks for
                    // nothing any more: only a declined call says it was not.
                    if !matches!(why, Refusal::Elsewhere | Refusal::Withdrawn)
                        || !denied.calls.is_empty()
                    {
                        out.push(denied.draft());
                    }
                }
            }
            _ => {}
        }
    }
}

/// The approval of an approval event: its title, who answered, and the rule that did.
struct Answered {
    title: String,
    by: Option<String>,
    rule: Option<String>,
    session: Option<i64>,
    read_only: bool,
}

impl Answered {
    /// Whether the rule is none the person wrote (`OWN`).
    fn own(&self) -> bool {
        self.read_only
            || self
                .rule
                .as_deref()
                .zip(self.session)
                .is_some_and(|(id, session)| {
                    crate::approval::rules::tools_choice(id, session).is_some()
                })
    }
}

/// `Not run: LEMON did not answer (npm test)`: the call was refused for want of the person's
/// answer (section 8.6).
pub(super) fn not_answered(what: &str, at: i64) -> Draft {
    fact(
        "blocked",
        format!("Not run: LEMON did not answer ({what})"),
        at,
    )
    .coded("steps.fact.notAnswered", json!({"what": what}))
}

/// What a call would have run or used: its command or its tool.
fn call_name(e: &Ev) -> String {
    match e.kind.as_str() {
        "command" => first_line(e.text("command").unwrap_or(""), 140),
        "read" => e
            .text("pattern")
            .map(str::to_owned)
            .or_else(|| read_paths(e).into_iter().next())
            .unwrap_or_else(|| read_tool(e)),
        _ => e.text("name").unwrap_or("").to_owned(),
    }
}

/// What a declined call is called when no approval names it: the title an approval of the call
/// has (`Run <command>`, `Use <tool>`, section 8.1), not the call's summary, which words an
/// outcome the call never had (`Ran rm README.md (failed)`).
fn call_title(e: &Ev) -> String {
    let named = match e.kind.as_str() {
        "command" => call_command(e).map(|c| format!("Run {}", cut(c, 160))),
        "tool" => e
            .text("name")
            .filter(|n| !n.is_empty())
            .map(|n| format!("Use {n}")),
        "read" => Some(format!("Use {}", read_tool(e))),
        _ => None,
    };
    named.unwrap_or_else(|| e.summary.clone())
}

/// The agent's tool behind a `read` event.
fn read_tool(e: &Ev) -> String {
    e.text("tool").unwrap_or("Read").to_owned()
}

/// The first line of a command event's command.
fn call_command(e: &Ev) -> Option<&str> {
    e.text("command")
        .map(|c| c.lines().next().unwrap_or("").trim())
        .filter(|c| !c.is_empty())
}

/// That title as an argument of a sentence, with the code an approval's title has.
fn call_said(e: &Ev, title: &str) -> Value {
    let said = match (call_command(e), e.text("name")) {
        (Some(command), _) => crate::coded!(
            "approval.title.run",
            json!({"command": cut(command, 136)}),
            title
        ),
        (None, Some(tool)) => crate::coded!("approval.title.use", json!({"tool": tool}), title),
        (None, None) if e.kind == "read" => {
            crate::coded!("approval.title.use", json!({"tool": read_tool(e)}), title)
        }
        (None, None) => return json!(title),
    };
    json!(said)
}

/// Keeps the newest draft of each slot: the form a step updated in place ends with.
pub fn newest_per_slot(drafts: &mut Vec<Draft>) {
    let mut last: HashMap<String, usize> = HashMap::new();
    for (i, d) in drafts.iter().enumerate() {
        if let Some(slot) = &d.slot {
            last.insert(slot.clone(), i);
        }
    }
    let mut i = 0;
    drafts.retain(|d| {
        let keep = d.slot.as_ref().is_none_or(|s| last.get(s) == Some(&i));
        i += 1;
        keep
    });
}

/// The steps the events of one episode give, read in one go, in the order of `Ev::key`.
pub fn derive(events: &[Ev], frame: &Frame) -> Vec<Draft> {
    let mut state = State::default();
    let mut out: Vec<Draft> = Vec::new();
    let mut events: Vec<&Ev> = events.iter().collect();
    events.sort_by_key(|e| e.key());
    for e in events {
        if e.pending {
            if frame.closed {
                state.pass_over(e);
                continue;
            }
            break;
        }
        state.feed(e, frame, &mut out);
    }
    out.extend(state.unverified(frame));
    newest_per_slot(&mut out);
    out.sort_by_key(|d| d.at);
    out
}

/// The kinds of events the rules read.
const READ_KINDS: &str = "'command', 'edit', 'read', 'tool', 'prompt', 'session', 'commit', \
    'revert', 'approval', 'message'";

/// An episode as the rules need it.
pub(crate) struct Info {
    pub workspace: String,
    pub session: i64,
    pub actor: String,
    ended: Option<i64>,
    state: String,
    /// The session of the episode has ended.
    over: bool,
}

pub(crate) fn load(c: &Connection, episode: i64) -> Result<Option<Info>> {
    Ok(c.prepare_cached(
        "SELECT e.workspace, e.session, s.actor, e.ended, e.state, s.state='ended'
         FROM episodes e JOIN sessions s ON s.id=e.session WHERE e.id=?1",
    )?
    .query_row([episode], |r| {
        Ok(Info {
            workspace: r.get(0)?,
            session: r.get(1)?,
            actor: r.get(2)?,
            ended: r.get(3)?,
            state: r.get(4)?,
            over: r.get(5)?,
        })
    })
    .optional()?)
}

/// What the earlier episodes of the turn that `episode` goes on with left unchecked; none for an
/// episode that began a turn. Their events are read again, so it is asked for only when the
/// episode has ended without an edit or a check of its own.
pub(crate) fn before(c: &Connection, session: i64, episode: i64) -> Result<Option<Unchecked>> {
    let first = super::store::first_of_turn(c, session, episode)?;
    if first == episode {
        return Ok(None);
    }
    let filter = "e.session=?1 AND e.episode>=?2 AND e.episode<?3";
    let events = select(c, session, filter, &[&session, &first, &episode])?;
    let mut state = State::default();
    for e in &events {
        if e.pending {
            state.pass_over(e);
        } else {
            state.feed(e, &Frame::default(), &mut Vec::new());
        }
    }
    Ok(state.unchecked())
}

/// The frame of an episode from its record and the start of the session's next episode.
pub(crate) fn frame(c: &Connection, info: &Info, episode: i64) -> Result<Frame> {
    let next = super::store::next_episode(c, info.session, episode)?;
    let goes_on = next.is_some_and(|(_, _, goes_on)| goes_on);
    let next = next.map(|(_, started, _)| started);
    let running = info.state == "running";
    let own = if running { None } else { info.ended };
    Ok(Frame {
        end: own,
        next,
        first_prompt: None,
        closed: !running || next.is_some(),
        over: info.over,
        goes_on,
        before: None,
        agent: match info.actor.as_str() {
            "claude-code" => Some("Claude Code"),
            "codex" => Some("Codex"),
            "cursor" => Some("Cursor"),
            _ => None,
        },
    })
}

/// The first prompt of a session.
pub(crate) fn first_prompt(c: &Connection, workspace: &str, session: i64) -> Result<Option<i64>> {
    Ok(c.prepare_cached(
        "SELECT MIN(id) FROM events WHERE workspace=?1 AND kind='prompt' AND session=?2",
    )?
    .query_row(params![workspace, session], |r| r.get(0))
    .optional()?
    .flatten())
}

/// The text of an approval's stored title (a `Coded` in JSON, section 8.1).
fn title_text(stored: &str) -> String {
    serde_json::from_str::<Value>(stored)
        .ok()
        .and_then(|t| t.get("text").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| stored.to_owned())
}

/// The key the journal keeps in `calls` while a command waits for its end
/// (`journal/channels.rs`, `pending_key`).
fn pending(c: &Connection, session: i64, event: i64) -> Result<bool> {
    Ok(
        c.prepare_cached("SELECT EXISTS(SELECT 1 FROM calls WHERE session=?1 AND call=?2)")?
            .query_row(params![session, format!("pending\n{event}")], |r| r.get(0))?,
    )
}

/// An approval's stored title with its code, or null for a title without one.
fn title_said(stored: &str) -> Value {
    serde_json::from_str::<Value>(stored)
        .ok()
        .filter(|t| t.get("code").is_some_and(Value::is_string))
        .unwrap_or(Value::Null)
}

/// An approval that let nothing through, as a declined call names it.
struct Answer {
    id: String,
    title: String,
    said: Value,
    state: String,
    by: Option<String>,
    /// Why it ended without an answer, when that is known.
    why: Option<String>,
    /// Found by the ID of the call.
    named: bool,
}

impl Answer {
    fn json(&self) -> Value {
        json!({"id": self.id, "title": self.title, "said": self.said, "state": self.state,
               "by": self.by, "why": self.why, "named": self.named})
    }
}

/// The approval a declined call answers: the one of its call ID, else, for a call reported
/// without one, a request for the same command or tool that ended in the minute around it. One
/// that expired or was withdrawn let nothing through either, and nobody declined it.
fn denied_approval(c: &Connection, session: i64, e: &Ev) -> Result<Option<Answer>> {
    if let Some(call) = &e.call {
        let found = c
            .prepare_cached(
                "SELECT id, title, state, decided_by FROM approvals
                 WHERE state IN ('denied', 'expired', 'cancelled') AND session=?1 AND call=?2
                 ORDER BY requested DESC LIMIT 1",
            )?
            .query_row(params![session, call], |r| {
                Ok(Answer {
                    id: r.get(0)?,
                    title: title_text(&r.get::<_, String>(1)?),
                    said: title_said(&r.get::<_, String>(1)?),
                    state: r.get(2)?,
                    by: r.get(3)?,
                    why: None,
                    named: true,
                })
            })
            .optional()?;
        if let Some(mut found) = found {
            found.why = why_of(c, &found.id);
            return Ok(Some(found));
        }
    }
    let mut stmt = c.prepare_cached(
        "SELECT id, title, tool_name, detail, state, decided_by FROM approvals
         WHERE state IN ('denied', 'expired', 'cancelled') AND session=?1
           AND decided BETWEEN ?2 AND ?3
           AND (call IS NULL OR ?4 IS NULL) ORDER BY decided DESC",
    )?;
    let rows = stmt.query_map(
        params![session, e.at - 60_000, e.at + 60_000, e.call],
        |r| {
            Ok((
                Answer {
                    id: r.get(0)?,
                    title: title_text(&r.get::<_, String>(1)?),
                    said: title_said(&r.get::<_, String>(1)?),
                    state: r.get(4)?,
                    by: r.get(5)?,
                    why: None,
                    named: false,
                },
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        },
    )?;
    for row in rows {
        let (mut answer, tool_name, detail) = row?;
        let same = match e.kind.as_str() {
            "command" => {
                let detail: Value = serde_json::from_str(&detail).unwrap_or(Value::Null);
                let asked = detail.get("command").and_then(Value::as_str);
                asked.is_some_and(|a| Some(a.trim()) == e.text("command").map(str::trim))
            }
            "tool" => e.text("name") == Some(tool_name.as_str()),
            "read" => read_tool(e) == tool_name,
            _ => false,
        };
        if same {
            answer.why = why_of(c, &answer.id);
            return Ok(Some(answer));
        }
    }
    Ok(None)
}

/// Reads the events of `episode` that `filter` selects, in the order the rules read them
/// (`Ev::key`), with what the rules need from the rest of the journal: an approval's title, a
/// declined call's approval, whether a command still waits for its end, the place of a change
/// the command scan stored.
fn select(
    c: &Connection,
    session: i64,
    filter: &str,
    args: &[&dyn rusqlite::ToSql],
) -> Result<Vec<Ev>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT e.id, e.at, e.kind, e.summary, e.detail, e.call, v.id,
           (SELECT at FROM command_ends WHERE event=e.id),
           COALESCE(json_extract(v.detail, '$.command'), '')
         FROM events e LEFT JOIN events v ON e.kind='edit'
           AND v.id=CAST(json_extract(e.detail, '$.via') AS INTEGER) AND v.kind='command'
           AND v.episode=e.episode AND v.id<e.id
         WHERE {filter} AND e.kind IN ({READ_KINDS})"
    ))?;
    let mut rows = stmt.query(args)?;
    let mut events = Vec::new();
    while let Some(r) = rows.next()? {
        let detail: String = r.get(4)?;
        let kind: String = r.get(2)?;
        let summary: String = r.get(3)?;
        let mut e = Ev::new(
            r.get(0)?,
            r.get(1)?,
            &kind,
            &summary,
            serde_json::from_str(&detail).unwrap_or(Value::Null),
        );
        e.call = r.get(5)?;
        if let Some(via) = r.get(6)? {
            e.place = crate::journal::place_of_change(via, &r.get::<_, String>(8)?);
        }
        e.ended = r.get(7)?;
        events.push(e);
    }
    events.sort_by_key(Ev::key);
    for e in &mut events {
        match e.kind.as_str() {
            "approval" => {
                if let Some(id) = e.detail.get("approval").and_then(Value::as_str) {
                    let found: Option<Answered> = c
                        .prepare_cached(
                            "SELECT a.title, a.decided_by, a.rule, r.session,
                                    COALESCE(json_extract(r.match, '$.readOnly'), 0)
                             FROM approvals a LEFT JOIN approval_rules r ON r.id=a.rule
                             WHERE a.id=?1",
                        )?
                        .query_row([id], |r| {
                            Ok(Answered {
                                title: r.get(0)?,
                                by: r.get(1)?,
                                rule: r.get(2)?,
                                session: r.get(3)?,
                                read_only: r.get(4)?,
                            })
                        })
                        .optional()?;
                    let why = why_of(c, id);
                    if let Some(found) = found {
                        e.detail[WHY] = json!(why);
                        e.detail[TITLE] = json!(title_text(&found.title));
                        e.detail[SAID] = title_said(&found.title);
                        e.detail[OWN] = json!(found.own());
                        e.detail[BY] = json!(found.by);
                        e.detail[RULE] = json!(found.rule);
                    }
                    // The event of a rule's decision says what the rule matches.
                    let code: Option<String> = c
                        .prepare_cached("SELECT summary_code FROM events WHERE id=?1")?
                        .query_row([e.id], |r| r.get(0))
                        .optional()?
                        .flatten();
                    let said = code.and_then(|code| serde_json::from_str::<Value>(&code).ok());
                    if let Some(matched) = said.map(|said| said["args"]["match"].clone())
                        && !matched.is_null()
                    {
                        e.detail[MATCH] = matched;
                    }
                }
            }
            "command" if !e.declined() => e.pending = pending(c, session, e.id)?,
            _ => {}
        }
        if matches!(e.kind.as_str(), "command" | "tool" | "read")
            && e.declined()
            && let Some(answer) = denied_approval(c, session, e)?
        {
            e.detail[APPROVAL] = answer.json();
        }
    }
    Ok(events)
}

/// Every event of an episode the rules read.
pub(crate) fn load_events(c: &Connection, session: i64, episode: i64) -> Result<Vec<Ev>> {
    select(c, session, "e.episode=?1", &[&episode])
}

/// The events of an episode stored or changed after `seq`.
pub(crate) fn events_since(
    c: &Connection,
    session: i64,
    episode: i64,
    seq: i64,
) -> Result<Vec<Ev>> {
    select(c, session, "e.episode=?1 AND e.seq>?2", &[&episode, &seq])
}

/// Derives the steps of an episode from all its events again and stores the ones that are not
/// stored yet (section 9.4). Returns how many were stored or changed. Only agent sessions have
/// steps: a person's or git's span has none. Running it again stores nothing.
pub fn run(c: &Connection, episode: i64) -> Result<usize> {
    super::feed::rerun(c, episode)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: i64, kind: &str, summary: &str, detail: Value) -> Ev {
        Ev::new(id, 1000 + id * 10, kind, summary, detail)
    }

    fn told(mut detail: Value) -> Value {
        crate::journal::tell(&mut detail);
        detail
    }

    fn command(id: i64, command: &str, exit: i64) -> Ev {
        ev(
            id,
            "command",
            &format!("Ran {command}"),
            told(
                json!({"kind":"command","command":command,"exitCode":exit,"failed":exit != 0,
                   "check":crate::journal::is_check(command),"declined":false}),
            ),
        )
    }

    fn edit(id: i64, path: &str) -> Ev {
        ev(
            id,
            "edit",
            &format!("Edited {path}"),
            json!({"kind":"edit","path":path}),
        )
    }

    fn read(id: i64, path: &str) -> Ev {
        ev(
            id,
            "read",
            &format!("Read {path}"),
            json!({"kind":"read","paths":[path]}),
        )
    }

    fn of_rule<'a>(steps: &'a [Draft], rule: &str) -> Vec<&'a Draft> {
        steps
            .iter()
            .filter(|d| d.source == format!("rule:{rule}"))
            .collect()
    }

    #[test]
    fn a_read_that_was_not_let_through_is_no_file_looked_at() {
        let not = |id: i64, declined: bool| {
            let mut e = read(id, &format!("src/f{id}.rs"));
            e.detail["notRead"] = json!(true);
            if declined {
                e.detail["declined"] = json!(true);
                e.detail["declinedBy"] = json!("user_reject");
            }
            e
        };
        // Two were read; the others wait or were refused.
        let seen = [
            read(1, "src/a.rs"),
            not(2, false),
            not(3, true),
            read(4, "src/b.rs"),
        ];
        let steps = derive(&seen, &Frame::default());
        assert!(of_rule(&steps, "investigating").is_empty(), "{steps:?}");
        let mut more = seen.to_vec();
        more.push(read(5, "src/c.rs"));
        let steps = derive(&more, &Frame::default());
        let looked = of_rule(&steps, "investigating");
        assert_eq!(looked.last().unwrap().text, "Looking through src (3 files)");
        assert_eq!(looked.last().unwrap().events, [1, 4, 5]);
        // The refusal is a fact of its own, as a command's is.
        assert!(steps.iter().any(|s| s.text == "You declined to use Read"));
        // Once a request lets its read through, the rules see another event.
        let mut waited = not(2, false);
        let before = reads(&waited);
        waited.detail.as_object_mut().unwrap().remove("notRead");
        assert_ne!(reads(&waited), before);
    }

    /// The English of the app's texts, each plural form as `key#form`.
    fn words_of_the_window() -> serde_json::Map<String, Value> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../ui/l10n/host.json");
        let texts: serde_json::Map<String, Value> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut out = serde_json::Map::new();
        for (key, sides) in texts {
            match &sides[0] {
                Value::Object(forms) => {
                    for (form, text) in forms {
                        out.insert(format!("{key}#{form}"), text.clone());
                    }
                }
                text => {
                    out.insert(key, text.clone());
                }
            }
        }
        out
    }

    /// The window writes the request from its texts; exports and the `lemonade` command read these.
    #[test]
    fn the_answer_of_the_person_has_the_words_of_the_window() {
        let words = words_of_the_window();
        let mut seen = 0;
        for (key, title) in &words {
            let Some(name) = key.strip_prefix("approval.title.") else {
                continue;
            };
            let phrase = words[&format!("steps.request.{name}")].as_str().unwrap();
            let title = title.as_str().unwrap();
            let said = request(title).unwrap_or_else(|| panic!("{title} has no words"));
            let whole = |form: &str| words[form].as_str().unwrap().replace("{request}", phrase);
            assert_eq!(said, phrase, "{key}");
            assert_eq!(allowed(title), whole("steps.approvedTo"));
            assert_eq!(declined(title), whole("steps.declinedTo"));
            seen += 1;
        }
        assert!(seen >= 14, "{seen}");
        // A sentence of the agent's own is no title of LEMON's.
        assert_eq!(
            allowed("Claude Code asks to edit a.ts"),
            "You approved Claude Code asks to edit a.ts"
        );
    }

    #[test]
    fn what_the_person_answered_a_question_is_a_fact_in_the_words_of_the_window() {
        let replied = |more: Value| {
            let mut detail = json!({"approval": "q-7", "phase": "decided", "decision": null,
                                    "question": "Which store\nshould it use?"});
            for (key, value) in more.as_object().unwrap() {
                detail[key] = value.clone();
            }
            Ev::new(7, 70, "approval", "You answered", detail)
        };
        let words = words_of_the_window();
        for (more, code, text) in [
            (
                json!({"answer": "Redis"}),
                "steps.fact.answered",
                "You answered \"Which store should it use?\": Redis",
            ),
            (
                json!({"answer": null, "secret": true}),
                "steps.fact.answeredSecret",
                "You answered \"Which store should it use?\" (secret)",
            ),
            (
                json!({"answer": null}),
                "steps.fact.leftToAgent",
                "You let the agent decide: Which store should it use?",
            ),
        ] {
            let steps = derive(&[replied(more)], &Frame::default());
            assert_eq!(steps.len(), 1, "{steps:?}");
            let (step, said) = (&steps[0], steps[0].text_code.as_ref().unwrap());
            assert_eq!((step.text.as_str(), said.code.as_str()), (text, code));
            assert_eq!(
                (step.kind, step.at, &step.events[..]),
                ("progress", 70, &[7][..])
            );
            assert_eq!(step.provenance, Provenance::Fact);
            // The window has the marks of a printed text.
            let shown = words[code].as_str().unwrap().replace(['“', '”'], "\"");
            let shown = shown.replace("{question}", "Which store should it use?");
            assert_eq!(shown.replace("{answer}", "Redis"), text);
            // It is no reason for the edit that comes after it.
            assert!(ANSWERS.contains(&code));
        }
        // A long answer is cut in the row; the event has it whole.
        let long = "word ".repeat(80);
        let steps = derive(&[replied(json!({"answer": long}))], &Frame::default());
        assert!(steps[0].text.ends_with('…'), "{}", steps[0].text);
        assert!(steps[0].text.chars().count() < 200);
    }

    #[test]
    fn a_call_nobody_answered_is_not_declined_by_the_person() {
        let mut away = command(1, "npm test", 1);
        away.detail["declined"] = json!(true);
        away.detail["declinedBy"] = json!("user_reject");
        let person = derive(
            &[away.clone(), command(2, "npm test -- --bail", 0)],
            &Frame::default(),
        );
        assert!(
            person
                .iter()
                .any(|s| s.text == "You declined to run npm test")
        );
        assert!(person.iter().any(|s| s.source == "rule:retry-after-deny"));
        away.detail["unanswered"] = json!(true);
        let nobody = derive(
            &[away, command(2, "npm test -- --bail", 0)],
            &Frame::default(),
        );
        assert!(
            nobody
                .iter()
                .any(|s| s.text == "Not run: LEMON did not answer (npm test)")
        );
        assert!(
            !nobody.iter().any(|s| s.text.contains("ou declined")),
            "{nobody:?}"
        );
    }

    #[test]
    fn a_request_nobody_answered_and_its_call_are_one_step() {
        // The request expires with its call, before or after the call's own report (section 8.6).
        let ended = |id| {
            ev(
                id,
                "approval",
                "Expired: Run npm test",
                json!({"approval": "a1", "phase": "expired", "_title": "Run npm test"}),
            )
        };
        let call = |id, unanswered: bool| {
            let mut call = declined_by(id, "npm test", "a1", "Run npm test");
            call.detail[APPROVAL]["state"] = json!("expired");
            call.detail["unanswered"] = json!(unanswered);
            call
        };
        let said = |events: &[Ev]| {
            let steps = derive(events, &Frame::default());
            assert_eq!(steps.len(), 1, "{steps:?}");
            assert_eq!(steps[0].events.len(), events.len());
            steps[0].text.clone()
        };
        let away = "Not run: LEMON did not answer (npm test)";
        assert_eq!(said(&[ended(1), call(2, true)]), away);
        assert_eq!(said(&[call(1, true), ended(2)]), away);
        // A session that ended left it unanswered: no tool of LEMON's refused the call.
        assert_eq!(said(&[ended(1)]), "Not answered: Run npm test");
        assert_eq!(
            said(&[ended(1), call(2, false)]),
            "Not answered: Run npm test"
        );
        // The call is refused before LEMON ends its approval: their call ID joins them.
        let mut first = call(1, true);
        first.detail.as_object_mut().unwrap().remove(APPROVAL);
        let mut later = ended(2);
        (first.call, later.call) = (Some("c1".to_owned()), Some("c1".to_owned()));
        assert_eq!(said(&[first, later]), away);
    }

    #[test]
    fn a_refused_call_is_stated_while_another_call_still_waits() {
        // Two calls of one message: the request of the first is over, the second still waits, and
        // the events after it are read when it ends.
        let mut waits = command(2, "echo other", 0);
        waits.pending = true;
        for (event, title) in [
            (
                denial(3, "a1", "Run echo away"),
                "You declined to run echo away",
            ),
            (
                ev(
                    3,
                    "approval",
                    "Expired: Run echo away",
                    json!({"approval": "a1", "phase": "expired", "_title": "Run echo away"}),
                ),
                "Not run: LEMON did not answer (echo away)",
            ),
        ] {
            let mut call = declined_by(1, "echo away", "a1", "Run echo away");
            if event.text("phase") == Some("expired") {
                call.detail[APPROVAL]["state"] = json!("expired");
                call.detail["unanswered"] = json!(true);
            }
            let events = [call, waits.clone(), event];
            let steps = derive(&events, &Frame::default());
            assert_eq!(steps.len(), 1, "{steps:?}");
            assert_eq!(
                (steps[0].text.as_str(), &steps[0].events[..]),
                (title, &[1][..])
            );
            // The other call ended: the same step rests on the approval's event too.
            let mut ended = events.clone();
            ended[1].pending = false;
            let whole = derive(&ended, &Frame::default());
            let step = whole.iter().find(|s| s.text == title).unwrap();
            assert_eq!(step.events, [1, 3]);
            assert_eq!(step.slot, steps[0].slot, "it is updated in place");
        }
    }

    #[test]
    fn i1_fail_edit_pass_gives_one_fixed_step_naming_the_files() {
        let events = [
            command(1, "cd app && npm test", 1),
            edit(2, "src/budget/limits.ts"),
            edit(3, "src/budget/money.ts"),
            edit(4, "src/budget/limits.ts"),
            command(5, "npm test", 0),
        ];
        let steps = derive(&events, &Frame::default());
        let fixed = of_rule(&steps, "fixed");
        assert_eq!(fixed.len(), 1);
        let step = fixed[0];
        assert_eq!(step.kind, "fixed");
        assert_eq!(step.provenance, Provenance::Inference);
        assert_eq!(
            step.text,
            "Fixed: npm test passes after editing 2 files (src/budget/limits.ts, src/budget/money.ts)"
        );
        assert_eq!(step.events, [1, 2, 3, 4, 5]);
        assert_eq!(step.text_code.as_ref().unwrap().code, "steps.fixed");
        assert!(of_rule(&steps, "broke").is_empty());
    }

    #[test]
    fn a_check_is_the_same_wherever_its_output_goes() {
        let rule = |first: (&str, i64), then: (&str, i64), rule: &str| {
            let events = [
                command(1, first.0, first.1),
                edit(2, "a.ts"),
                command(3, then.0, then.1),
            ];
            let steps = derive(&events, &Frame::default());
            let found = of_rule(&steps, rule);
            found.first().map(|step| step.text.clone())
        };
        let lint = "npm run lint";
        let piped = "npm run lint 2>&1 | tail -20";
        assert_eq!(
            rule((piped, 1), (lint, 0), "fixed").as_deref(),
            Some("Fixed: npm run lint passes after editing 1 file (a.ts)")
        );
        assert_eq!(
            rule((piped, 0), ("npm run lint 2>&1", 1), "broke").as_deref(),
            Some("npm run lint 2>&1 now fails after editing a.ts")
        );
        // The pass of a pipe is the one of its last command: nothing says that the check passes.
        assert_eq!(rule((lint, 1), (piped, 0), "fixed"), None);
        let events = [
            command(1, lint, 1),
            edit(2, "a.ts"),
            command(3, piped, 0),
            command(4, lint, 0),
        ];
        let steps = derive(&events, &Frame::default());
        assert_eq!(of_rule(&steps, "fixed")[0].events, [1, 2, 4]);
    }

    #[test]
    fn a_check_that_never_failed_or_with_no_edit_between_is_not_fixed() {
        let none = derive(
            &[
                command(1, "npm test", 0),
                edit(2, "a.ts"),
                command(3, "npm test", 0),
            ],
            &Frame::default(),
        );
        assert!(of_rule(&none, "fixed").is_empty());
        let no_edit = derive(
            &[command(1, "npm test", 1), command(2, "npm test", 0)],
            &Frame::default(),
        );
        assert!(of_rule(&no_edit, "fixed").is_empty());
        // Another check passing is not the same check.
        let other = derive(
            &[
                command(1, "npm test", 1),
                edit(2, "a.ts"),
                command(3, "npm run lint", 0),
            ],
            &Frame::default(),
        );
        assert!(of_rule(&other, "fixed").is_empty());
    }

    #[test]
    fn i2_pass_edit_fail_gives_one_blocked_step() {
        let events = [
            command(1, "npm test", 0),
            edit(2, "src/io/csv.ts"),
            command(3, "npm test", 1),
        ];
        let steps = derive(&events, &Frame::default());
        let broke = of_rule(&steps, "broke");
        assert_eq!(broke.len(), 1);
        assert_eq!(broke[0].kind, "blocked");
        assert_eq!(broke[0].provenance, Provenance::Inference);
        assert_eq!(
            broke[0].text,
            "npm test now fails after editing src/io/csv.ts"
        );
        assert!(of_rule(&steps, "fixed").is_empty());
    }

    #[test]
    fn i3_an_episode_ending_with_edits_and_no_check_gives_one_next_step() {
        let events = [read(1, "a.ts"), edit(2, "a.ts")];
        let ended = Frame {
            end: Some(5000),
            ..Frame::default()
        };
        let steps = derive(&events, &ended);
        let not = of_rule(&steps, "unverified");
        assert_eq!(not.len(), 1);
        assert_eq!(not[0].kind, "next");
        assert_eq!(
            not[0].text,
            "Not verified: no check ran after the last edit"
        );
        // It lists no edit: a `Not verified` line is never the step of an edit (section 6.9).
        assert!(not[0].events.is_empty(), "{:?}", not[0].events);
        assert_eq!(not[0].at, 5000);
        // Still running: nothing yet. A check after the edit: nothing either.
        assert!(of_rule(&derive(&events, &Frame::default()), "unverified").is_empty());
        let checked = [edit(1, "a.ts"), command(2, "cargo test", 0)];
        assert!(of_rule(&derive(&checked, &ended), "unverified").is_empty());
        // No edit at all: nothing to verify.
        assert!(of_rule(&derive(&[read(1, "a.ts")], &ended), "unverified").is_empty());
    }

    /// The person wrote while a check ran: the episode has ended before the check has.
    #[test]
    fn a_check_that_still_runs_when_the_episode_ends_decides_what_is_verified() {
        let runs = |id: i64, text: &str| Ev {
            pending: true,
            ..command(id, text, 0)
        };
        let ended = Frame {
            end: Some(5000),
            closed: true,
            ..Frame::default()
        };
        let over = Frame {
            over: true,
            ..ended.clone()
        };
        let said = |events: &[Ev], frame: &Frame| -> Vec<String> {
            of_rule(&derive(events, frame), "unverified")
                .iter()
                .map(|d| d.text.clone())
                .collect()
        };
        let waits = [edit(1, "a.ts"), runs(2, "npm test")];
        assert!(said(&waits, &ended).is_empty());
        for exit in [0, 1] {
            let told = [edit(1, "a.ts"), command(2, "npm test", exit)];
            assert!(said(&told, &ended).is_empty());
        }
        // The session is over: nobody tells the result any more.
        assert_eq!(
            said(&waits, &over),
            ["Not verified: the result of the last check was not told"]
        );
        // Another command that still runs verifies nothing, and neither does a check from before
        // the edit.
        let none = ["Not verified: no check ran after the last edit"];
        assert_eq!(said(&[edit(1, "a.ts"), runs(2, "sleep 9")], &ended), none);
        assert_eq!(said(&[runs(1, "npm test"), edit(2, "a.ts")], &ended), none);
    }

    /// A check inside a longer command ran, and only an end that can be no other part's is its result.
    #[test]
    fn a_check_inside_a_longer_command_has_the_result_its_end_tells() {
        let said = |events: &[Ev]| -> Vec<String> {
            let ended = Frame {
                end: Some(5000),
                ..Frame::default()
            };
            of_rule(&derive(events, &ended), "unverified")
                .iter()
                .map(|d| d.text.clone())
                .collect()
        };
        let untold = ["Not verified: the result of the last check was not told"];
        let none = ["Not verified: no check ran after the last edit"];
        for (line, tells) in [
            ("git diff && npm test 2>&1 | grep -c fail", [false, false]),
            ("npm test; echo done", [false, false]),
            (
                "lemonade-host note rounding=cents && npm test",
                [true, false],
            ),
            ("npm test && git add -A && git commit -m x", [true, false]),
            ("set -e\nnpm run gen\ncargo test --locked", [true, false]),
            ("lemonade-host note rounding=cents; npm test", [true, true]),
        ] {
            for (exit, tells) in [0, 1].into_iter().zip(tells) {
                let steps = said(&[edit(1, "a.ts"), command(2, line, exit)]);
                assert_eq!(steps.is_empty(), tells, "{line}: {exit}");
                assert!(tells || steps == untold, "{line}: {exit}");
            }
            let before = [command(1, line, 0), edit(2, "a.ts")];
            assert_eq!(said(&before), none, "{line}");
        }
        // The code is the one of the whole command, so the fact of the check does not name it.
        let mut run = command(1, "npm test && git add -A && git commit -m x", 1);
        run.detail["output"] = json!("ℹ pass 1\nℹ fail 1\n");
        run.detail = told(run.detail);
        let facts = verify_lines(&derive(&[run], &Frame::default()));
        assert_eq!(facts, [("npm test failed".to_owned(), Provenance::Fact)]);
        // The words of a check are none, and a check of its own tells its result.
        for line in ["echo 'then npm test'", "git log --grep 'npm test'"] {
            let run = command(2, line, 0);
            assert_eq!(said(&[edit(1, "a.ts"), run]), none, "{line}");
        }
        let run = command(3, "npm test", 0);
        let first = command(2, "git diff && npm test", 0);
        assert!(said(&[edit(1, "a.ts"), first, run]).is_empty());
    }

    /// The VERIFY lines of a derivation: kind, text and provenance.
    fn verify_lines(steps: &[Draft]) -> Vec<(String, Provenance)> {
        steps
            .iter()
            .filter(|d| d.kind == "verify")
            .map(|d| (d.text.clone(), d.provenance))
            .collect()
    }

    /// A pass after the newest edit is one VERIFY line, the fact of its event: the rule
    /// `verified` stores no second line that says the same (section 9.4), and the edit is
    /// verified all the same, so `unverified` does not fire.
    #[test]
    fn a_check_that_passes_after_the_newest_edit_is_one_verify_line() {
        let ended = Frame {
            end: Some(9000),
            ..Frame::default()
        };
        // The order of the recorded Claude Code session: another check fails, an edit, a pass.
        let events = [
            command(1, "npm test -- checkout", 1),
            edit(2, "src/checkout/retry.ts"),
            command(3, "npm test", 0),
        ];
        let steps = derive(&events, &ended);
        assert_eq!(
            verify_lines(&steps),
            [
                (
                    "npm test -- checkout failed (exit 1)".to_owned(),
                    Provenance::Fact
                ),
                ("npm test passed".to_owned(), Provenance::Fact),
            ]
        );
        let passed = steps.iter().find(|d| d.text == "npm test passed").unwrap();
        assert_eq!(passed.events, [3]);
        assert_eq!(passed.text_code.as_ref().unwrap().code, "steps.fact.passed");
        assert!(of_rule(&steps, "verified").is_empty());
        assert!(of_rule(&steps, "unverified").is_empty());
        // The other order: the check passed before the edit, then again after it.
        let events = [
            command(1, "npm test", 0),
            edit(2, "a.ts"),
            command(3, "npm test", 0),
            command(4, "npm test", 0),
        ];
        let steps = derive(&events, &ended);
        assert_eq!(
            verify_lines(&steps),
            [
                ("npm test passed".to_owned(), Provenance::Fact),
                ("npm test passed".to_owned(), Provenance::Fact),
                ("npm test passed".to_owned(), Provenance::Fact),
            ]
        );
        assert_eq!(
            steps
                .iter()
                .filter(|d| d.kind == "verify")
                .map(|d| d.events.clone())
                .collect::<Vec<_>>(),
            [vec![1], vec![3], vec![4]],
            "one line per check event"
        );
        assert!(of_rule(&steps, "unverified").is_empty());
    }

    #[test]
    fn a_fixed_check_has_its_two_facts_and_the_fixed_step_and_no_third_verify_line() {
        let events = [
            command(1, "npm test", 1),
            edit(2, "src/a.ts"),
            command(3, "npm test", 0),
        ];
        let steps = derive(&events, &Frame::default());
        assert_eq!(
            verify_lines(&steps),
            [
                ("npm test failed (exit 1)".to_owned(), Provenance::Fact),
                ("npm test passed".to_owned(), Provenance::Fact),
            ]
        );
        assert_eq!(of_rule(&steps, "fixed").len(), 1);
    }

    /// The edit a pass covers stays verified without a line of its own: only an edit after the
    /// newest check makes the episode unverified when it ends.
    #[test]
    fn an_edit_covered_by_a_pass_is_verified_until_a_newer_edit() {
        let ended = Frame {
            end: Some(9000),
            ..Frame::default()
        };
        let covered = [edit(1, "a.ts"), command(2, "cargo test", 0)];
        assert!(of_rule(&derive(&covered, &ended), "unverified").is_empty());
        // A failing check after the edit is a check too: the episode says how it came out.
        let failed = [edit(1, "a.ts"), command(2, "cargo test", 101)];
        let steps = derive(&failed, &ended);
        assert!(of_rule(&steps, "unverified").is_empty());
        assert_eq!(
            verify_lines(&steps),
            [("cargo test failed (exit 101)".to_owned(), Provenance::Fact)]
        );
        let newer = [
            edit(1, "a.ts"),
            command(2, "cargo test", 0),
            edit(3, "b.ts"),
        ];
        let steps = derive(&newer, &ended);
        let not = of_rule(&steps, "unverified");
        assert_eq!(not.len(), 1);
        assert!(not[0].events.is_empty(), "{:?}", not[0].events);
        assert_eq!(not[0].at, 9000);
        assert_eq!(
            verify_lines(&steps),
            [("cargo test passed".to_owned(), Provenance::Fact)]
        );
    }

    #[test]
    fn i4_reads_give_one_progress_step_that_names_the_module_and_counts_files() {
        let mut events: Vec<Ev> = (1..=5)
            .map(|i| read(i, &format!("src/budget/f{i}.ts")))
            .collect();
        let steps = derive(&events, &Frame::default());
        let found = of_rule(&steps, "investigating");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].kind, "progress");
        assert_eq!(found[0].text, "Looking through src/budget (5 files)");
        assert_eq!(found[0].slot.as_deref(), Some("investigating"));
        // More reads: still one step, with the new count.
        events.extend((6..=8).map(|i| read(i, &format!("src/budget/f{i}.ts"))));
        let more = derive(&events, &Frame::default());
        let found = of_rule(&more, "investigating");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].text, "Looking through src/budget (8 files)");
        // Two reads are not enough; reads after an edit do not count.
        assert!(of_rule(&derive(&events[..2], &Frame::default()), "investigating").is_empty());
        let after_edit = [
            edit(1, "a.ts"),
            read(2, "x/a.ts"),
            read(3, "x/b.ts"),
            read(4, "x/c.ts"),
        ];
        assert!(of_rule(&derive(&after_edit, &Frame::default()), "investigating").is_empty());
    }

    #[test]
    fn two_edits_in_one_module_give_one_updated_progress_step() {
        let events = [
            edit(1, "src/io/csv.ts"),
            edit(2, "src/io/dates.ts"),
            edit(3, "src/cli.ts"),
        ];
        let steps = derive(&events, &Frame::default());
        let changing = of_rule(&steps, "editing-module");
        assert_eq!(changing.len(), 1);
        assert_eq!(changing[0].text, "Changing src/io (2 files)");
        assert_eq!(changing[0].events, [1, 2]);
    }

    #[test]
    fn a_declined_call_followed_by_the_same_tool_gives_a_decision() {
        let mut declined = command(1, "touch blocked.txt", 1);
        declined.detail["declined"] = json!(true);
        declined.detail["declinedBy"] = json!("user_reject");
        let events = [
            declined,
            read(2, "a.ts"),
            command(3, "node -e 1 > blocked.txt", 0),
        ];
        let steps = derive(&events, &Frame::default());
        let retry = of_rule(&steps, "retry-after-deny");
        assert_eq!(retry.len(), 1);
        assert_eq!(retry[0].kind, "decision");
        assert_eq!(
            retry[0].text,
            "Tried another way after you declined Run touch blocked.txt"
        );
        assert_eq!(retry[0].events, [1, 3]);
        // The declined call itself is a fact.
        assert!(steps.iter().any(|d| d.provenance == Provenance::Fact
            && d.text == "You declined to run touch blocked.txt"));
    }

    /// The next thing on the agent's list is no other way to what the person declined: only a call
    /// that does the same, or names the same target, is.
    #[test]
    fn only_a_call_to_the_same_end_is_another_way() {
        let ways = |declined: &str, next: &str| -> usize {
            let mut call = command(1, declined, 1);
            call.detail["declined"] = json!(true);
            call.detail["declinedBy"] = json!("user_reject");
            let steps = derive(&[call, command(2, next, 0)], &Frame::default());
            of_rule(&steps, "retry-after-deny").len()
        };
        for (declined, next) in [
            ("rm -rf data", "rm -r data/old"),
            (
                "rm data/expenses.json",
                "git rm --cached data/expenses.json",
            ),
            (
                "cd /w && rm data/expenses.json",
                "mv ./data/expenses.json /tmp/x.json",
            ),
            (
                "curl https://example.invalid/a.sh",
                "wget https://example.invalid/b.sh",
            ),
            ("git push origin main", "git push --force"),
            ("npm install left-pad", "npm install left-pad --no-save"),
        ] {
            assert_eq!(ways(declined, next), 1, "{declined} / {next}");
        }
        for (declined, next) in [
            ("rm data/expenses.json", "npm test"),
            ("git push origin main", "git status"),
            ("npm install left-pad", "npm test"),
            ("curl https://example.invalid/a.sh", "ls -la"),
            ("rm -rf node_modules", "cat package.json"),
            // The same request again.
            ("npm install left-pad", "npm install left-pad"),
        ] {
            assert_eq!(ways(declined, next), 0, "{declined} / {next}");
        }
        // An edit of another file is none either.
        let mut refused = edit(1, "src/a.ts");
        refused.detail["declined"] = json!(true);
        refused.detail["declinedBy"] = json!("user_reject");
        for (path, expected) in [("src/a.ts", 1), ("src/b.ts", 0)] {
            let steps = derive(&[refused.clone(), edit(2, path)], &Frame::default());
            assert_eq!(
                of_rule(&steps, "retry-after-deny").len(),
                expected,
                "{path}"
            );
        }
    }

    /// The person wrote into the running turn: what it left unchecked is said by its last episode.
    #[test]
    fn what_a_turn_left_unchecked_is_said_where_the_turn_ends() {
        let ended = Frame {
            end: Some(5000),
            closed: true,
            ..Frame::default()
        };
        let goes_on = Frame {
            goes_on: true,
            ..ended.clone()
        };
        let said = |events: &[Ev], frame: &Frame| -> Vec<String> {
            of_rule(&derive(events, frame), "unverified")
                .iter()
                .map(|d| d.text.clone())
                .collect()
        };
        let none = ["Not verified: no check ran after the last edit"];
        assert!(said(&[edit(1, "a.ts")], &goes_on).is_empty());
        assert_eq!(said(&[edit(1, "a.ts")], &ended), none);
        // The last episode has no edit of its own.
        let after = |untold: bool, running: bool| Frame {
            before: Some(Unchecked {
                at: 1010,
                untold,
                running,
            }),
            ..ended.clone()
        };
        assert_eq!(said(&[command(2, "ls", 0)], &after(false, false)), none);
        assert!(said(&[command(2, "npm test", 0)], &after(false, false)).is_empty());
        assert!(said(&[command(2, "npm test", 1)], &after(false, false)).is_empty());
        assert!(said(&[], &after(false, true)).is_empty(), "it still runs");
        let untold = ["Not verified: the result of the last check was not told"];
        assert_eq!(said(&[], &after(true, false)), untold);
        // Its own edit decides when it has one.
        let own = [edit(2, "b.ts"), command(3, "npm test", 0)];
        assert!(said(&own, &after(true, false)).is_empty());
    }

    #[test]
    fn facts_state_checks_messages_commits_reverts_and_the_persons_controls() {
        let events = [
            ev(
                1,
                "prompt",
                "Prompt: Add it",
                json!({"text":"Add it","via":"lemon"}),
            ),
            command(2, "npm test", 1),
            command(3, "cargo clippy", 0),
            ev(
                4,
                "prompt",
                "Prompt: Also",
                json!({"text":"Also add docs\nplease","via":"steer"}),
            ),
            ev(
                5,
                "commit",
                "Committed",
                json!({"sha":"abc","subject":"Add budget","branch":"main"}),
            ),
            ev(
                6,
                "revert",
                "Reverted",
                json!({"revert":"r1","target":"episode #3","files":[]}),
            ),
            ev(7, "session", "Session paused", json!({"phase":"paused"})),
            ev(8, "session", "Session stopping", json!({"phase":"stop"})),
            ev(9, "session", "Agent stopped", json!({"phase":"stop"})),
        ];
        let steps = derive(
            &events,
            &Frame {
                first_prompt: Some(1),
                ..Frame::default()
            },
        );
        let facts: Vec<_> = steps
            .iter()
            .filter(|d| d.provenance == Provenance::Fact)
            .map(|d| d.text.as_str())
            .collect();
        assert_eq!(
            facts,
            [
                "npm test failed (exit 1)",
                "cargo clippy passed",
                "You said: Also add docs",
                "Committed Add budget",
                "Undid episode #3",
                "Paused by you",
                "Stopped by you",
            ]
        );
        assert!(
            steps
                .iter()
                .all(|d| d.source == "event" || d.source.starts_with("rule:"))
        );
    }

    /// A commit of a command that does not say it commits: only the time puts it there.
    #[test]
    fn a_commit_made_while_another_command_ran_is_an_inference() {
        let commit = |id: i64, detail: Value| ev(id, "commit", "Committed", detail);
        let events = [
            commit(
                1,
                json!({"sha":"abc","subject":"Add budget","during":"./release.sh"}),
            ),
            commit(2, json!({"sha":"def","subject":"Add limit"})),
        ];
        let steps = derive(&events, &Frame::default());
        let said: Vec<_> = steps
            .iter()
            .map(|d| (d.text.as_str(), d.provenance, d.source.as_str()))
            .collect();
        assert_eq!(
            said,
            [
                (
                    "Commit made while ./release.sh ran: Add budget",
                    Provenance::Inference,
                    "rule:commit-during"
                ),
                ("Committed Add limit", Provenance::Fact, "event"),
            ]
        );
        assert_eq!(steps[0].events, [1]);
    }

    /// A prompt LEMON wrote for a code Run's retry (`by: lemon`, section 9.4) is LEMON's words; a
    /// prompt with no `by` is the person's, whichever way it went (N3-P2-22).
    #[test]
    fn lemons_own_retry_reads_as_lemons_and_a_persons_message_as_theirs() {
        let events = [
            ev(
                1,
                "prompt",
                "Prompt: Add it",
                json!({"text":"Add it","via":"lemon"}),
            ),
            ev(
                2,
                "prompt",
                "Prompt: npm test failed",
                json!({"text":"npm test failed with exit 1.
Fix it and run it again.","via":"lemon","by":"lemon"}),
            ),
            ev(
                3,
                "prompt",
                "Prompt: Keep the test",
                json!({"text":"Keep the test as it is.","via":"steer"}),
            ),
            ev(
                4,
                "prompt",
                "Prompt: Again",
                json!({"text":"Try once more.","via":"steer","by":"lemon"}),
            ),
        ];
        let steps = derive(
            &events,
            &Frame {
                first_prompt: Some(1),
                ..Frame::default()
            },
        );
        let facts: Vec<_> = steps
            .iter()
            .filter(|d| d.provenance == Provenance::Fact)
            .map(|d| {
                (
                    d.text.as_str(),
                    d.text_code.as_ref().map(|c| c.code.as_str()),
                    d.events.clone(),
                )
            })
            .collect();
        assert_eq!(
            facts,
            [
                (
                    "LEMON asked again: npm test failed with exit 1.",
                    Some("steps.fact.lemonAsked"),
                    vec![2]
                ),
                (
                    "You said: Keep the test as it is.",
                    Some("steps.fact.said"),
                    vec![3]
                ),
                (
                    "LEMON asked again: Try once more.",
                    Some("steps.fact.lemonAsked"),
                    vec![4]
                ),
            ]
        );
    }

    /// A stop or pause that names its `reason` was LEMON's own (a Run that ended its agents after
    /// apply, reject, cancel or supersede, section 7.1): no `Stopped by you`, no `Paused by you`.
    #[test]
    fn a_stop_or_pause_lemon_made_itself_is_no_fact_of_the_person() {
        for reason in [
            "run-applied",
            "run-rejected",
            "run-cancelled",
            "run-superseded",
            "run-removed",
            "run-replaced",
        ] {
            let events = [
                ev(
                    1,
                    "session",
                    "Session paused",
                    json!({"phase":"paused","reason":reason}),
                ),
                ev(
                    2,
                    "session",
                    "Session stopping",
                    json!({"phase":"stop","reason":reason}),
                ),
                ev(3, "session", "Session ended", json!({"phase":"end"})),
            ];
            let steps = derive(&events, &Frame::default());
            assert!(
                steps.iter().all(|d| d.provenance != Provenance::Fact),
                "{reason}: {:?}",
                steps.iter().map(|d| d.text.as_str()).collect::<Vec<_>>()
            );
        }
        // The person's own stop and pause have no reason.
        let events = [
            ev(
                1,
                "session",
                "Session paused",
                json!({"phase":"paused","reason":null}),
            ),
            ev(
                2,
                "session",
                "Session stopping",
                json!({"phase":"stop","reason":null}),
            ),
        ];
        let facts: Vec<_> = derive(&events, &Frame::default())
            .into_iter()
            .filter(|d| d.provenance == Provenance::Fact)
            .map(|d| d.text)
            .collect();
        assert_eq!(facts, ["Paused by you", "Stopped by you"]);
    }

    /// `Stop this reply`: the turn ended because the person asked, and the session goes on. A host
    /// that restarted names its reason.
    #[test]
    fn a_turn_the_person_stopped_says_so() {
        let interrupted = |reason: Value| {
            let detail = json!({"phase":"interrupted","reason":reason});
            derive(
                &[ev(1, "session", "Session interrupted", detail)],
                &Frame::default(),
            )
        };
        let steps = interrupted(Value::Null);
        let facts: Vec<_> = steps
            .iter()
            .map(|d| {
                let code = d.text_code.as_ref().map(|c| c.code.as_str());
                (d.text.as_str(), code, d.provenance, d.events.clone())
            })
            .collect();
        assert_eq!(
            facts,
            [(
                "You stopped this reply",
                Some("steps.fact.turnStopped"),
                Provenance::Fact,
                vec![1]
            )]
        );
        assert!(interrupted(json!("LEMON restarted")).is_empty());
    }

    /// A declined call that answers a denied approval, as `load` reads it.
    fn declined_by(id: i64, command_text: &str, approval: &str, title: &str) -> Ev {
        let mut call = command(id, command_text, 1);
        call.detail["declined"] = json!(true);
        call.detail["failed"] = json!(true);
        call.summary = format!("Ran {command_text} (failed)");
        call.detail[APPROVAL] = json!({"id": approval, "title": title});
        call
    }

    fn denial(id: i64, approval: &str, title: &str) -> Ev {
        ev(
            id,
            "approval",
            "Approval decided",
            json!({"approval":approval,"phase":"decided","decision":"deny","_title":title}),
        )
    }

    #[test]
    fn an_approval_decision_is_a_fact_worded_by_the_approval_and_its_declined_call_belongs_to_it() {
        let approved = ev(
            1,
            "approval",
            "Edit a.ts",
            json!({"approval":"a1","phase":"decided","decision":"allow",
                   "_title":"Claude Code asks to edit a.ts"}),
        );
        // The call is reported after the denial, as a driven stream reports it, and minutes
        // later, as a transcript read late reports it: one step either way.
        for late in [1, 600_000] {
            let mut call = declined_by(3, "rm -rf x", "a2", "Run rm -rf x");
            call.at = 1020 + late;
            let steps = derive(
                &[approved.clone(), denial(2, "a2", "Run rm -rf x"), call],
                &Frame::default(),
            );
            let facts: Vec<_> = steps.iter().map(|d| d.text.as_str()).collect();
            assert!(facts.contains(&"You approved Claude Code asks to edit a.ts"));
            let declined: Vec<_> = steps
                .iter()
                .filter(|d| d.text.starts_with("You declined"))
                .collect();
            assert_eq!(declined.len(), 1, "{facts:?}");
            assert_eq!(declined[0].text, "You declined to run rm -rf x");
            assert_eq!(declined[0].events, [2, 3]);
            assert_eq!(declined[0].owns, [3]);
            assert_eq!(declined[0].at, 1020);
        }
    }

    #[test]
    fn a_declined_call_stored_before_its_denial_belongs_to_the_denial() {
        let steps = derive(
            &[
                declined_by(1, "rm README.md", "a9", "Run rm README.md"),
                denial(2, "a9", "Run rm README.md"),
            ],
            &Frame::default(),
        );
        let texts: Vec<_> = steps.iter().map(|d| d.text.as_str()).collect();
        assert_eq!(texts, ["You declined to run rm README.md"]);
        assert_eq!(steps[0].events, [1, 2]);
    }

    /// An approval event as `select` completes it: who decided, and what the rule matches.
    fn decided(id: i64, phase: &str, decision: Option<&str>, by: Option<&str>) -> Ev {
        let mut e = ev(
            id,
            "approval",
            "Allowed by rule: npm test",
            json!({"kind":"approval","approval":"a-1","phase":phase,"decision":decision}),
        );
        e.detail[TITLE] = json!("Run npm test -- checkout");
        e.detail[BY] = json!(by);
        e
    }

    #[test]
    fn what_a_rule_decided_is_never_the_persons_answer() {
        let none = |e: Ev| assert!(derive(&[e], &Frame::default()).is_empty());
        let one = |e: Ev| {
            let steps = derive(&[e], &Frame::default());
            assert_eq!(steps.len(), 1, "{steps:?}");
            let code = steps[0].text_code.clone().unwrap().code;
            (steps[0].text.clone(), code, steps[0].provenance)
        };
        let mut rule = decided(1, "decided", Some("allow"), Some("rule"));
        rule.detail[MATCH] = json!("npm test");
        assert_eq!(
            one(rule.clone()),
            (
                "Allowed by rule: npm test".to_owned(),
                "steps.fact.allowedByRule".to_owned(),
                Provenance::Fact
            )
        );
        // The two rules LEMON brings itself: read-only commands, and its own notes, which match
        // nothing the event could name. A choice of the Tools picker is marked as they are.
        rule.detail[MATCH] = json!("read-only commands");
        rule.detail[OWN] = json!(true);
        none(rule);
        none(decided(1, "decided", Some("allow"), Some("rule")));
        let person = decided(1, "decided", Some("allow"), Some("person"));
        assert_eq!(one(person).0, "You allowed it to run npm test -- checkout");
        let denied = decided(1, "decided", Some("deny"), Some("rule"));
        assert_eq!(one(denied).0, "Declined by rule: Run npm test -- checkout");
        let person = decided(1, "decided", Some("deny"), Some("person"));
        assert_eq!(one(person).0, "You declined to run npm test -- checkout");
    }

    #[test]
    fn a_request_nobody_answered_or_answered_elsewhere_was_not_declined_by_the_person() {
        let call = |state: &str| {
            let mut call = ev(
                2,
                "command",
                "Ran npm test -- checkout (failed)",
                json!({"kind":"command","command":"npm test -- checkout","exitCode":null,
                       "failed":true,"check":true,"declined":true}),
            );
            call.detail[APPROVAL] = json!({"id":"a-1","title":"Run npm test -- checkout",
                "state":state,"by":null});
            call
        };
        let again = command(3, "npm test", 0);
        let shown = |events: &[Ev]| -> Vec<(String, Vec<i64>)> {
            derive(events, &Frame::default())
                .into_iter()
                .filter(|d| d.kind == "blocked" || d.kind == "decision")
                .map(|d| (d.text, d.events))
                .collect()
        };
        assert_eq!(
            shown(&[
                decided(1, "expired", None, None),
                call("expired"),
                again.clone()
            ]),
            [
                (
                    "Not answered: Run npm test -- checkout".to_owned(),
                    vec![1, 2]
                ),
                (
                    "Tried another way after a request was not allowed: Run npm test -- checkout"
                        .to_owned(),
                    vec![2, 3]
                ),
            ]
        );
        // Answered elsewhere: it says so only when the call was declined there.
        assert!(shown(&[decided(1, "cancelled", None, None)]).is_empty());
        assert_eq!(
            shown(&[decided(1, "cancelled", None, None), call("cancelled")]),
            [(
                "Declined outside LEMON: Run npm test -- checkout".to_owned(),
                vec![1, 2]
            )]
        );
        // Withdrawn with its turn or its call: nobody answered it anywhere. Alone it says nothing.
        for why in ["turn", "withdrawn"] {
            let mut ended = decided(1, "cancelled", None, None);
            ended.detail[WHY] = json!(why);
            let mut refused = call("cancelled");
            refused.detail[APPROVAL]["why"] = json!(why);
            assert!(shown(&[ended.clone()]).is_empty());
            for events in [[ended.clone(), refused.clone()], [refused, ended]] {
                assert_eq!(
                    shown(&events).pop(),
                    Some((
                        "Not answered: Run npm test -- checkout".to_owned(),
                        vec![1, 2]
                    )),
                    "{why}"
                );
            }
        }
    }

    #[test]
    fn a_search_over_the_whole_project_counts_as_its_root() {
        let search = |id: i64| ev(id, "read", "Searched", json!({"kind":"read","paths":["."]}));
        let steps = derive(&[search(1), search(2), search(3)], &Frame::default());
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].text, "Looking through the project root (1 file)");
        assert_eq!(
            steps[0].text_code.as_ref().unwrap().code,
            "steps.investigating.root"
        );
    }

    #[test]
    fn a_retry_after_a_denied_approval_is_worded_by_the_approval() {
        let steps = derive(
            &[
                denial(1, "a9", "Run rm README.md"),
                declined_by(2, "rm README.md", "a9", "Run rm README.md"),
                command(3, "git rm --cached README.md", 0),
            ],
            &Frame::default(),
        );
        let texts: Vec<_> = steps.iter().map(|d| d.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "You declined to run rm README.md",
                "Tried another way after you declined Run rm README.md",
            ]
        );
        assert!(!texts.iter().any(|t| t.contains("(failed)")));
    }

    #[test]
    fn a_declined_call_without_an_approval_is_worded_by_its_event() {
        let mut call = command(1, "touch x", 1);
        call.detail["declined"] = json!(true);
        let steps = derive(&[denial(2, "a1", "Run ls"), call], &Frame::default());
        let texts: Vec<_> = steps.iter().map(|d| d.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "It was not allowed to run touch x",
                "You declined to run ls"
            ]
        );
    }

    #[test]
    fn feeding_events_one_at_a_time_gives_the_steps_of_one_derivation() {
        let events = vec![
            read(1, "src/a.ts"),
            read(2, "src/b.ts"),
            read(3, "lib/c.ts"),
            read(4, "src/a.ts"),
            command(5, "npm test", 1),
            edit(6, "src/a.ts"),
            edit(7, "src/b.ts"),
            command(8, "npm test", 0),
            command(9, "npm test", 0),
            edit(10, "lib/c.ts"),
            denial(11, "a1", "Run rm x"),
            declined_by(12, "rm x", "a1", "Run rm x"),
            command(13, "ls", 0),
            edit(14, "lib/d.ts"),
            command(15, "npm test", 1),
        ];
        let frame = Frame {
            end: Some(9000),
            ..Frame::default()
        };
        let mut state = State::default();
        let mut fed = Vec::new();
        for e in &events {
            state.feed(e, &frame, &mut fed);
        }
        fed.extend(state.unverified(&frame));
        newest_per_slot(&mut fed);
        fed.sort_by_key(|d| d.at);
        assert_eq!(fed, derive(&events, &frame));
        assert!(fed.len() >= 8, "{fed:#?}");
    }

    #[test]
    fn checks_are_compared_by_their_normalized_text() {
        assert_eq!(
            normalize_check("cd /work/app &&  NODE_ENV=test  npm   test"),
            "npm test"
        );
        assert_eq!(normalize_check("npm test"), "npm test");
        assert_eq!(
            normalize_check("A=1 B=2 cargo test --all"),
            "cargo test --all"
        );
    }
}
