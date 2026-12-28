//! The wire types of the flow methods (docs/extension.md section 22.2, `extension/src/shared/flow.ts`).
//! Field names are camelCase on the wire, as the TypeScript mirrors spell them.
use super::codes::Coded;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub path: String,
    /// `passed`, `failed` or `not-run`.
    pub result: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowNode {
    pub id: String,
    /// `cluster`, `folder`, `module`, `file`, `tests`, `other`, `external` or `asset`.
    pub level: &'static str,
    pub path: String,
    pub name: String,
    pub language: Option<&'static str>,
    /// The reason of the entry point this node is or holds (section 12.4).
    pub entry: Option<String>,
    pub face: Option<String>,
    pub files: usize,
    pub modules: usize,
    pub lines: u64,
    pub unresolved: usize,
    /// No arrow leads here from an entry point, but an import that is not drawn may.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub maybe_reached: bool,
    pub parent: Option<String>,
    pub openable: bool,
    pub open: bool,
    pub tests: Option<Vec<TestResult>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowEdge {
    pub from: String,
    pub to: String,
    pub kinds: Vec<&'static str>,
    pub count: usize,
    pub type_only: bool,
    pub cfg: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowCluster {
    pub node: String,
    pub files: usize,
    pub modules: usize,
    pub opened: Option<Coded>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Excluded {
    pub patterns: Vec<String>,
    pub files: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Indexing {
    pub done: usize,
    pub total: usize,
}

/// A file a `package.json` names as its entry whose source the index does not have (section 12.4).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnplacedEntry {
    /// The path of the `package.json`.
    pub manifest: String,
    /// The file as it is written there, without `./`.
    pub file: String,
    /// The file is there, in no language the map draws; absent when no source was found.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub exists: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowGraph {
    pub revision: i64,
    pub level: &'static str,
    pub nodes: Vec<FlowNode>,
    pub edges: Vec<FlowEdge>,
    pub entries: Vec<String>,
    /// The entry points no source was found for, by the `package.json` that names them.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unplaced_entries: Vec<UnplacedEntry>,
    pub layers: BTreeMap<String, usize>,
    pub clusters: Vec<FlowCluster>,
    /// The paths of the files that are no source, for a request that asks for them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub others: Option<Vec<String>>,
    pub excluded: Excluded,
    /// The files of the index, source files and other files: what the boxes add up to at every
    /// level, whatever is open.
    pub total_files: usize,
    /// The modules of the index, at every level as many as the module level draws.
    pub total_modules: usize,
    /// How many source files the folder has, when that is more than `files::MAX_SOURCE`: the rest
    /// is not in the graph.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_sources: Option<usize>,
    pub indexing: Option<Indexing>,
    /// When the index last read the files (host clock, ms).
    pub read: i64,
    /// What the boxes say about checks (section 12.7); absent while there are no boxes yet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checks: Option<FlowChecks>,
}

/// What the boxes of a graph say about checks: the answer of `live::checks` at one moment.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowChecks {
    /// The journal's `seq` it was decided at: what the journal took after that is not in it.
    pub seq: i64,
    pub nodes: Vec<CheckMark>,
    pub tests: Vec<CheckBox>,
    /// When a check began, by its event, where that is not the time of the event.
    pub began: BTreeMap<i64, i64>,
}

/// What a node says: `passed`, `failed` or `stale`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckMark {
    pub node: String,
    pub state: &'static str,
    pub text: Coded,
    /// The time of the newest check that counts for the node.
    pub at: i64,
    /// The event of the check that says it.
    pub check: i64,
}

/// What a tests box says: its files, and when the first thing changed that a passed one stands on.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckBox {
    pub node: String,
    pub files: Vec<CheckedFile>,
    pub since: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckedFile {
    pub path: String,
    /// `passed`, `failed`, `stale` (it passed, and something it stands on changed) or `not-run`.
    pub result: &'static str,
    /// The event of the check with that result, and when it began.
    pub check: Option<i64>,
    pub began: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactStart {
    pub path: String,
    pub symbol: Option<String>,
    /// What the symbol is, as in `ChainNode`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainNode {
    pub path: String,
    pub symbol: Option<String>,
    /// What the symbol is: `function` (a method is one), `class`, `interface`, `type` or `value`;
    /// absent without a symbol and when the scan cannot tell.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
    pub how: Coded,
    pub entry: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDistance {
    pub path: String,
    pub distance: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleDistance {
    pub node: String,
    pub distance: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactTest {
    pub path: String,
    pub covers: Coded,
    pub result: Coded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactCommand {
    pub name: String,
    pub entry: String,
    /// `commander`, `yargs`, `argparse`, `clap` or `cobra`.
    pub framework: String,
}

/// One episode that changed the start of an Impact (`WHAT CHANGED IT`, section 12.9).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedBy {
    /// The episode's ID, as in `FlowImpact.episodes`.
    pub episode: i64,
    /// The episode's number in its workspace (`#14`), the one people read.
    pub number: i64,
    pub actor: String,
    pub tool: String,
    /// When the newest edit of the start's files in this episode happened.
    pub at: i64,
    /// The step that edit belongs to, null when it belongs to none.
    pub step: Option<ChangedStep>,
}

/// The step of a `ChangedBy`: the fields of a section 22.2 `Step` that a line needs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedStep {
    pub kind: String,
    pub text: String,
    pub text_code: Option<serde_json::Value>,
    pub provenance: serde_json::Value,
}

/// A decision on the way of a change (section 12.9): the text the person confirms, its state, and
/// the session and episode it was made in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpactDecision {
    pub id: i64,
    pub number: i64,
    pub key: String,
    pub value: String,
    /// `decided`, `confirmed` or `assumption`.
    pub status: String,
    pub actor: String,
    pub tool: Option<String>,
    pub session: Option<i64>,
    /// The episode's number (`#14`), not its ID.
    pub episode: Option<i64>,
}

/// A definition of a file: one a change touched, or one the walk starts at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ImpactSymbol {
    pub path: String,
    pub symbol: String,
    /// As `ChainNode::kind`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<&'static str>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowImpact {
    pub level: &'static str,
    pub start: ImpactStart,
    /// The other symbols the walk starts at together with `start`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also_starts: Vec<ImpactSymbol>,
    pub chain: Vec<ChainNode>,
    pub files: Vec<FileDistance>,
    pub modules: Vec<ModuleDistance>,
    pub tests: Vec<ImpactTest>,
    pub decisions: Vec<i64>,
    /// What each of `decisions` says and who made it, in the same order.
    pub decision_details: Vec<ImpactDecision>,
    pub episodes: Vec<i64>,
    /// Who made each of `episodes`, in the same order, and the step the newest edit belongs to.
    pub changed_by: Vec<ChangedBy>,
    pub entries: Vec<String>,
    pub commands: Vec<ImpactCommand>,
    pub inferences: Vec<Coded>,
    pub run: Vec<String>,
    pub not_reached: Vec<String>,
    /// Files the change may reach only through an import that is not drawn, those that hold such
    /// an import first; `not_reached` leaves them out.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub maybe: Vec<String>,
    /// As in `FlowGraph`: the files past `files::MAX_SOURCE` were not walked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_sources: Option<usize>,
    pub depth: usize,
    /// The definitions the change touched, in the order of the files asked for and of their lines,
    /// 100 at most; `None` where nobody asked for them (`flow.node`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_symbols: Option<Vec<ImpactSymbol>>,
    /// How many there are, when `changed_symbols` does not list them all.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_total: Option<usize>,
    /// None of the files asked for holds a definition LEMON reads.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_definitions: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindMatch {
    pub node: String,
    pub path: String,
    pub symbol: Option<String>,
    pub line: Option<u32>,
}

/// A name of the file `to` that the file `from` uses (docs/desktop.md section 12.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowUse {
    pub from: String,
    pub to: String,
    pub symbol: String,
    /// As `ChainNode::kind`; null when the scan cannot tell.
    pub kind: Option<&'static str>,
    /// A line the scope wrote uses the name, and the scope changed what it names. Only with a scope.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed: Option<bool>,
}

/// What an agent does at a node now (section 12.8, the side panel).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowNodeOverlay {
    /// `editing`, `reading`, `check`, `run`, `desktop` or `approval`.
    pub kind: &'static str,
    pub tool: Option<String>,
    pub session: Option<i64>,
    pub episode: Option<i64>,
    pub text: Coded,
    pub at: Option<i64>,
}
