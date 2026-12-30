//! What the window shows, as it goes over the wire (docs/desktop.md section 9.1). The TypeScript
//! side is `shared/app.ts`; the names are the same.
use crate::{coded::Coded, coderun::Rest, plan::Plan, risk::RiskSignal};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A folder whose conversations called LEMON.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Project {
    /// The engine's workspace.
    pub id: String,
    pub name: String,
    /// The folder above, when another project has the same name.
    pub above: Option<String>,
    pub root: String,
    pub branch: Option<String>,
    pub git: bool,
    pub called: i64,
    /// When it was on screen last.
    pub opened: Option<i64>,
    /// Requests that wait.
    pub waiting: u32,
    pub checks: CheckCommand,
    /// Whether its new conversations join by themselves (section 5.2).
    pub joins: bool,
    /// The repository it is a folder of, the same on every computer: the commit its history begins with
    /// (docs/inside.md section 9.3). `None` without a repository or a commit.
    pub repo: Option<String>,
}

/// The check command of a project (section 12.2).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct CheckCommand {
    /// The one the person set, which runs then.
    pub set: Option<String>,
    /// The one LEMON finds in the folder.
    pub found: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CallState {
    Working,
    Waiting,
    Idle,
    Ended,
}

/// How a conversation ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EndedHow {
    /// The agent was closed.
    Closed,
    /// A new conversation began in its place (`/clear`, `/new`).
    Cleared,
    /// Another conversation was opened in its place (`/resume`).
    Switched,
    /// Its process is gone.
    Gone,
}

impl EndedHow {
    /// How the agent ended that LEMON ran, by the state of its process. `None` while it goes on.
    pub fn of_process(state: &str) -> Option<EndedHow> {
        match state {
            "ended" => Some(EndedHow::Closed),
            "failed" | "interrupted" => Some(EndedHow::Gone),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CallEnd {
    pub at: i64,
    pub how: EndedHow,
}

/// Where a conversation of the window comes from: `/lemon app`, or work started here (12.10).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Called,
    App,
}

/// What runs a conversation, as LEMON reaches it (docs/inside.md section 3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReachBy {
    /// LEMON runs its agent: work started in the app, and a called conversation LEMON went on with.
    Lemon,
    /// Codex's shared daemon takes LEMON's messages.
    Daemon,
    /// Its own program runs it, and a hook of LEMON runs before each of its tool calls: a pause and a
    /// stop hold there.
    Hooks,
    /// Its own program runs it, and nothing of LEMON reaches it while it works: no pause and no stop.
    None,
}

/// What a message to a conversation does now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReachSend {
    /// It is taken at once.
    Now,
    /// At the agent's next tool call.
    Tool,
    /// When the turn that runs has ended, and LEMON goes on with the conversation then.
    Turn,
    /// LEMON goes on with the conversation now, and the message is its next turn.
    Takes,
    /// Nothing takes it.
    Never,
}

/// What the person holds a conversation with, whatever runs it: a pause from the press until `Continue`
/// or a message, a stop until the turn has ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Hold {
    Pause,
    Stop,
}

/// How LEMON reaches a conversation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Reach {
    pub by: ReachBy,
    pub send: ReachSend,
    /// The sentence for `Never`.
    pub why: Option<Coded>,
    pub hold: Option<Hold>,
}

/// A usage limit of an agent, as the record of the conversation tells it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Limit {
    pub at: i64,
    /// The agent's own sentence.
    pub text: String,
    /// When the agent is free again, where the record says it without a doubt.
    pub until: Option<i64>,
}

/// A conversation of the window.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Call {
    /// `<agent>/<conversation>`.
    pub id: String,
    pub project: String,
    pub origin: Origin,
    /// The Run whose copy it works in, `None` for every other conversation.
    pub run: Option<String>,
    pub agent: String,
    pub conversation: String,
    /// The engine's session, `None` until something of it was read.
    pub session: Option<i64>,
    pub title: String,
    pub state: CallState,
    pub called: i64,
    pub ended: Option<CallEnd>,
    /// Its last turn ended at a usage limit of its agent. `None` once a later turn began.
    pub limit: Option<Limit>,
    /// The command that goes on with it.
    pub resume: Option<String>,
    /// 0 to 1 while its first lines are read, `None` when all is read.
    pub reading: Option<f64>,
    pub reach: Reach,
}

/// The name of an agent as the window shows it.
pub fn agent_name(agent: &str) -> &'static str {
    match agent {
        "claude-code" => "Claude Code",
        "codex" => "Codex",
        _ => "Cursor",
    }
}

/// The name of a called conversation everywhere.
pub fn call_id(agent: &str, conversation: &str) -> String {
    format!("{agent}/{conversation}")
}

/// What `Always` would cover (section 7.9). `rule` goes back in `approval.decide` as it is.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Offer {
    pub text: Coded,
    pub rule: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestKind {
    Tool,
    Question,
    Plan,
    Apply,
    Conflict,
}

/// What answers a request: `approval.decide`, `question.answer`, or for a Run `coderun.approve` and
/// `coderun.resolve`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    Approval,
    Question,
    Run,
}

/// Where a request is asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Where {
    Window,
    Both,
    /// In the terminal now, without buttons in the window (section 7.6).
    Terminal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Answer {
    Allow,
    Always,
    Deny,
    /// Codex: let the terminal ask.
    Terminal,
    /// Cursor: let the command go to Cursor's own question.
    Pass,
    /// Answers to questions.
    Answer,
    Later,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestHow {
    Allowed,
    Denied,
    Answered,
    /// The person or the agent stopped the turn.
    Stopped,
    /// The conversation or its request is gone.
    Gone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestBy {
    Window,
    Terminal,
    Rule,
    Agent,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RequestEnd {
    pub at: i64,
    pub how: RequestHow,
    pub by: RequestBy,
    pub text: Coded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RequestState {
    Open,
    Ended,
}

/// Something an agent waits for, as a card shows it (section 7).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AppRequest {
    pub id: String,
    pub kind: RequestKind,
    pub via: Via,
    pub project: String,
    /// `None` for work that was started in the app.
    pub call: Option<String>,
    pub session: Option<i64>,
    pub agent: String,
    /// All of them where the work of several is asked about, `agent` first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agents: Option<Vec<String>>,
    /// The kind of the subagent that asks (section 7.10).
    pub subagent: Option<String>,
    /// The step of the plan its conversation works on.
    pub step: Option<String>,
    pub title: Coded,
    pub at: i64,
    #[serde(rename = "where")]
    pub place: Where,
    /// The agent asked and works on without the answer (section 7.4).
    #[serde(rename = "goesOn", skip_serializing_if = "std::ops::Not::not")]
    pub goes_on: bool,
    pub can: Vec<Answer>,
    pub offers: Vec<Offer>,
    /// The permission modes Claude Code suggests with it, in its order (docs/inside.md section 10).
    pub modes: Vec<String>,
    pub detail: Detail,
    pub state: RequestState,
    pub ended: Option<RequestEnd>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Detail {
    Tool(Box<ToolDetail>),
    Question(QuestionDetail),
    Plan(PlanDetail),
    Apply(ApplyDetail),
    Conflict(ConflictDetail),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileCount {
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

/// The rows of section 7.13. A row that is not known is `None`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ToolDetail {
    /// `command`, `edit`, `tool`, `permissions` or `network`, the `kind` of an approval.
    pub what: String,
    pub name: String,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub files: Vec<FileCount>,
    pub diff: Option<String>,
    pub input: Value,
    /// The agent's own words.
    pub reason: Option<String>,
    pub connects: Option<Coded>,
    pub changes: Option<Coded>,
    pub undo: Option<Coded>,
    pub risk: Vec<RiskSignal>,
    pub rule: Option<Coded>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AskedOption {
    pub label: String,
    pub about: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Asked {
    pub text: String,
    pub header: Option<String>,
    pub options: Vec<AskedOption>,
    /// More than one option can be chosen.
    pub several: bool,
    /// The agent marked the answer as a secret: the letters are not shown.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub secret: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct QuestionDetail {
    pub questions: Vec<Asked>,
    pub why: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlanDetail {
    /// The proposed plan, `None` when the agent wrote a text and reported no steps.
    pub plan: Option<String>,
    pub text: Option<String>,
    /// The last message of its agent in that turn, for a request with neither a plan nor a text.
    #[serde(rename = "lastMessage")]
    pub last_message: Option<String>,
    pub steps: u32,
    /// The sum of the sizes.
    pub size: u32,
    /// The agent that proposes it, then the others whose conversations work in the project.
    pub agents: Vec<String>,
    /// The decisions it keeps, in the person's words.
    pub keeps: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppliedFile {
    pub path: String,
    pub added: u32,
    pub removed: u32,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ApplyDetail {
    pub run: String,
    pub files: Vec<AppliedFile>,
    pub checks: Option<Coded>,
    /// The folder of the project changed since the copy was made.
    pub changed: bool,
    /// Those of its files that other work in progress changed too, `None` when that is not known.
    pub shared: Option<Vec<String>>,
    /// Why it cannot be applied now.
    pub blocked: Option<Coded>,
    /// Of what a partial approval left out (docs/inside.md section 5): the Run it is the rest of, the files
    /// that were applied before and those that are left. Absent for every other result.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rest: Option<Box<Rest>>,
}

/// A file that two agents changed at the same lines, each in a copy of its own (section 7.14).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConflictDetail {
    pub run: String,
    pub path: String,
    pub sides: Vec<ConflictSide>,
    /// How many checks run on the merged result, 0 when the project has none and `None` when nobody
    /// counted them.
    pub checks: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ConflictSide {
    /// The letter of the agent in its Run.
    pub agent: String,
    /// Whose work the version holds.
    pub tools: Vec<String>,
    /// What it answers for the example the title asks about.
    pub answer: Option<String>,
    /// The agent's own words about its version.
    pub says: Option<String>,
}

/// Two versions of one file beside the state both began with (section 12.10).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Comparison {
    pub run: String,
    pub path: String,
    /// The function the first place lies in, such as `parseDate()`.
    pub symbol: Option<String>,
    /// All files the merge could not put together, in their order.
    pub files: Vec<ComparedFile>,
    pub base: Version,
    pub sides: Vec<ComparedSide>,
    pub examples: Vec<ComparedExample>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ComparedFile {
    pub path: String,
    /// The letter of the version that was taken, `both` for a combined one, `None` while it waits.
    pub taken: Option<String>,
}

/// What one version of a file shows: its lines at each place, and its checks.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Version {
    pub places: Vec<VersionPlace>,
    pub checks: Option<VersionChecks>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct VersionPlace {
    /// The number of the first line in this version.
    pub start: usize,
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct VersionChecks {
    pub passed: i64,
    pub total: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ComparedSide {
    #[serde(flatten)]
    pub version: Version,
    pub agent: String,
    pub tools: Vec<String>,
    pub says: Option<String>,
    /// What its agent assumed in this work.
    pub assumed: Vec<String>,
    pub attempts: usize,
    /// From its beginning to the end of its last attempt, in ms.
    pub took: i64,
}

/// What went in, and the first line that came out of each version, `None` where it was not run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ComparedExample {
    pub input: String,
    pub base: Option<Shown>,
    pub sides: Vec<Option<Shown>>,
}

/// `ok` is false for a command that ended with an error.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Shown {
    pub text: String,
    pub ok: bool,
}

/// With `after`, a part that has not changed since is absent. `plan` is `null` when the project has
/// none.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct AppState {
    pub seq: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub projects: Option<Vec<Project>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calls: Option<Vec<Call>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requests: Option<Vec<AppRequest>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Option<Plan>>,
    /// How many pieces of work that were started in the app work now, over all projects (12.10).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<u32>,
    /// The number of the newest change of a Run, in any project: `coderun.list` has another answer
    /// when it is another one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runs: Option<i64>,
    /// What the host says of its records (16.1): it cannot write them now, or a store that could not be read is kept under another name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub records: Option<Option<Coded>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The names of `shared/app.ts`.
    #[test]
    fn a_request_goes_over_the_wire_with_the_names_of_the_window() {
        let request = AppRequest {
            id: "a-1".to_owned(),
            kind: RequestKind::Question,
            via: Via::Approval,
            project: "w-1".to_owned(),
            call: Some(call_id("claude-code", "c-1")),
            session: Some(4),
            agent: "claude-code".to_owned(),
            agents: None,
            subagent: None,
            step: None,
            title: Coded::new("approval.event.lemonNotes", json!({}), "Which one?"),
            at: 9,
            place: Where::Both,
            goes_on: false,
            can: vec![Answer::Answer, Answer::Later],
            offers: Vec::new(),
            modes: Vec::new(),
            detail: Detail::Question(QuestionDetail {
                questions: vec![Asked {
                    text: "Which one?".to_owned(),
                    header: None,
                    options: vec![AskedOption {
                        label: "A".to_owned(),
                        about: None,
                    }],
                    several: false,
                    secret: false,
                }],
                why: None,
            }),
            state: RequestState::Open,
            ended: None,
        };
        let wire = serde_json::to_value(&request).unwrap();
        assert_eq!(wire["where"], "both");
        assert_eq!(wire["call"], "claude-code/c-1");
        assert_eq!(wire["can"], json!(["answer", "later"]));
        assert_eq!(wire["detail"]["kind"], "question");
        assert_eq!(wire["detail"]["questions"][0]["several"], false);
        assert_eq!(wire["ended"], Value::Null);
        assert_eq!(wire.get("agents"), None, "absent for one");
    }

    #[test]
    fn a_part_that_did_not_change_is_absent_and_no_plan_is_null() {
        let nothing = AppState {
            seq: 3,
            ..AppState::default()
        };
        assert_eq!(serde_json::to_value(&nothing).unwrap(), json!({"seq": 3}));
        let none = AppState {
            seq: 3,
            plan: Some(None),
            ..AppState::default()
        };
        assert_eq!(
            serde_json::to_value(&none).unwrap(),
            json!({"seq": 3, "plan": null})
        );
    }
}
