//! A plan as it goes over the wire (docs/desktop.md section 8.1). The TypeScript side is
//! `shared/plan.ts`; the names are the same.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlanState {
    Proposed,
    Active,
    Done,
    Replaced,
}

/// Where a plan comes from: what an agent reported, or its own to-do list (section 8.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Reported,
    Todo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StepState {
    Todo,
    Doing,
    Done,
    Dropped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Claim,
    Inference,
    Fact,
    Person,
}

/// Where a value comes from. A passed check changes no source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub kind: SourceKind,
    /// `<agent>/<conversation>`.
    pub conversation: Option<String>,
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasonKind {
    Added,
    Split,
    Dropped,
    Resized,
    Moved,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reason {
    pub kind: ReasonKind,
    pub text: String,
    pub at: i64,
    pub conversation: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Task {
    pub name: String,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Step {
    pub id: String,
    pub feature: String,
    pub name: String,
    /// 1 to 5.
    pub size: u32,
    pub after: Vec<String>,
    pub state: StepState,
    pub now: Option<String>,
    /// 0 to 1, as the agent gave it.
    pub share: Option<f64>,
    pub tasks: Vec<Task>,
    pub owners: Vec<String>,
    pub started: Option<i64>,
    pub ended: Option<i64>,
    pub order: u32,
    pub by: Source,
    pub reason: Option<Reason>,
    /// 0 to 1, by the rule of section 8.4.
    pub part: f64,
    /// The minutes the agent expects it to take, when it said any.
    pub minutes: Option<f64>,
    /// When an undo of the person set it back to do again (section 8.3), until an agent takes it up.
    pub undone: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Feature {
    pub id: String,
    pub name: String,
    pub after: Vec<String>,
    pub order: u32,
    pub percent: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Was {
    pub value: u32,
    pub reason: String,
    pub at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Percent {
    pub value: u32,
    /// Sum of the sizes that are done.
    pub done: f64,
    /// Sum of all sizes that count.
    pub total: u32,
    pub estimate: bool,
    /// The value before it fell, until the value passed it again.
    pub was: Option<Was>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub id: String,
    pub workspace: String,
    /// 1 for the first plan of the project.
    pub number: u32,
    pub title: String,
    pub state: PlanState,
    pub from: Origin,
    pub features: Vec<Feature>,
    pub steps: Vec<Step>,
    pub percent: Percent,
    pub created: i64,
    pub updated: i64,
    pub seq: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PlanChange {
    pub id: i64,
    pub plan: String,
    pub at: i64,
    pub conversation: Option<String>,
    /// The `op` of `report_progress`, `set`, or `undo`, which has no conversation.
    pub op: String,
    pub step: Option<String>,
    pub reason: Option<String>,
    /// The percentage before and after.
    pub before: u32,
    pub after: u32,
}
