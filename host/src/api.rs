//! Project and context methods of protocol 1. See docs/protocol.md.
//!
//! The logic here works on one `Store` that only this process writes. It knows
//! nothing about sockets or the JSON envelope: `rpc.rs` parses frames, routes
//! to these methods and turns an `ApiError` into the error `kind`.
use crate::{
    coded::Coded,
    context::{self, Options},
    domain::{
        self, Blueprint, Change, Edit, Evaluation, History, Impact, Kind, NodeKind, Packet,
        Proposal, Provider, Role, digest, valid_id,
    },
    edit, policy, runtime, samples,
    store::{self, Store},
};
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

/// Name of the private folder below the host root that holds the ledger and
/// the project files.
pub const STORE_DIR: &str = "store";

const MAX_HISTORY: u64 = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    Invalid,
    NotFound,
    Stale,
    Conflict,
    Unsupported,
    Damaged,
    Internal,
}

impl ErrorKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::NotFound => "not_found",
            Self::Stale => "stale",
            Self::Conflict => "conflict",
            Self::Unsupported => "unsupported",
            Self::Damaged => "damaged",
            Self::Internal => "internal",
        }
    }
}

/// A failure with its protocol kind. The message is an English sentence and
/// never contains a file system path.
#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub kind: ErrorKind,
    pub message: String,
    /// The same sentence with its code and arguments, for a refusal the person reads
    /// (docs/extension.md section 6.13): the extension says it in their language.
    pub coded: Option<Box<Coded>>,
    /// The approval as it is stored, of a decision that came too late (section 8.7).
    pub approval: Option<Box<serde_json::Value>>,
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ApiError {}

pub type ApiResult<T> = Result<T, ApiError>;

pub fn fail(kind: ErrorKind, message: impl AsRef<str>) -> ApiError {
    ApiError {
        kind,
        message: sentence(message.as_ref()),
        coded: None,
        approval: None,
    }
}

/// A refusal the person reads: `fail` for a sentence built with `coded!`, which the app
/// shows in their language. A request that only a program can send wrong stays with `fail`.
pub fn refuse(kind: ErrorKind, said: Coded) -> ApiError {
    ApiError {
        kind,
        message: said.text.clone(),
        coded: Some(Box::new(said)),
        approval: None,
    }
}

fn invalid(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::Invalid, message)
}

fn not_found(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::NotFound, message)
}

fn conflict(message: impl AsRef<str>) -> ApiError {
    fail(ErrorKind::Conflict, message)
}

/// What a client hears of a failure inside the host.
pub const INTERNAL: &str = "LEMON's background program could not do this.";

/// Storage failures can mention the data folder, so none of their text is
/// passed on.
fn internal<E>(_: E) -> ApiError {
    fail(ErrorKind::Internal, INTERNAL)
}

fn damaged<E>(_: E) -> ApiError {
    fail(
        ErrorKind::Damaged,
        "The stored project file failed validation and was left unchanged",
    )
}

/// A failed write: damage to what the store holds is `damaged`, the rest is
/// `internal`. Either way the caller has taken back what the store journaled.
fn unwritten(error: anyhow::Error) -> ApiError {
    if store::is_damage(&error) {
        damaged(error)
    } else {
        internal(error)
    }
}

/// A failure to read stored rows other than the project file: damage to what
/// is stored is `damaged`, the rest is `internal`.
fn stored(error: anyhow::Error) -> ApiError {
    if store::is_damage(&error) {
        fail(
            ErrorKind::Damaged,
            "Stored data failed validation and was left unchanged",
        )
    } else {
        internal(error)
    }
}

/// Domain errors are written for people. Make each one a full sentence.
fn rejected(error: anyhow::Error) -> ApiError {
    invalid(error.to_string())
}

fn sentence(text: &str) -> String {
    let text = text.trim();
    if text.ends_with(['.', '!', '?']) {
        text.to_owned()
    } else {
        format!("{text}.")
    }
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let head: String = text.chars().take(max).collect();
        format!("{head}...")
    }
}

// Parameters. Names are camelCase, unknown names are rejected.

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NoParams {}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateParams {
    pub template: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub goal: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenParams {
    pub project: String,
    #[serde(default)]
    pub focus: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditParams {
    pub project: String,
    pub base: u64,
    pub change: String,
    pub edit: Edit,
    pub instruction: bool,
    #[serde(default)]
    pub focus: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProposeParams {
    pub project: String,
    pub focus: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImpactParams {
    pub project: String,
    pub proposal: Proposal,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmParams {
    pub project: String,
    pub base: u64,
    pub change: String,
    pub proposal: Proposal,
    #[serde(default)]
    pub focus: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RevertParams {
    pub project: String,
    pub base: u64,
    pub change: String,
    pub target: String,
    #[serde(default)]
    pub focus: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistoryParams {
    pub project: String,
    pub limit: u64,
    #[serde(default)]
    pub before: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeParams {
    pub project: String,
    pub id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportParams {
    pub project: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PreviewParams {
    pub project: String,
    pub focus: String,
    pub role: Role,
    pub provider: Provider,
    #[serde(default)]
    pub proposal: Option<Proposal>,
    pub excluded: Vec<String>,
    pub budget: usize,
}

// Results.

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub id: String,
    pub name: String,
    pub revision: u64,
    pub problem: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Projects {
    pub projects: Vec<ProjectSummary>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub blueprint: Blueprint,
    pub evaluation: Evaluation,
    pub fingerprint: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Written {
    #[serde(flatten)]
    pub state: ProjectState,
    pub change: Change,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposed {
    pub proposal: Proposal,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub changes: Vec<Change>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeDetail {
    pub change: Change,
    pub before: Blueprint,
    pub after: Blueprint,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub json: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub active_runs: u64,
    /// Paired clients as the link layer sees them (docs/remote.md). Empty on a remote connection.
    pub links: Vec<Value>,
}

const RECEIPTS: &str = "
CREATE TABLE IF NOT EXISTS api_receipts (
    change_id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    request TEXT NOT NULL
);";

pub struct Api {
    store: Store,
}

/// What one write asks for, apart from how it changes the blueprint.
struct Write<'a> {
    method: &'a str,
    project: &'a str,
    base: u64,
    change: &'a str,
    via: &'a str,
    focus: Option<&'a str>,
    /// Everything that makes the request what it is, except `focus`, which
    /// only picks the evaluation in the reply.
    content: Value,
}

impl Api {
    /// Opens the store in a private subfolder of the host root.
    pub fn open(root: &Path) -> Result<Self> {
        let store = Store::open(&root.join(STORE_DIR))?;
        store.db().execute_batch(RECEIPTS)?;
        // The run ledger shares this store. Its tables must exist before the
        // first preview reads the observations in them.
        runtime::ensure_schema(store.db())?;
        Ok(Self { store })
    }

    /// The one store, which the host shares between this API and the runtime.
    pub fn store(&mut self) -> &mut Store {
        &mut self.store
    }

    pub fn status(&self, active_runs: u64) -> Status {
        Status {
            active_runs,
            links: Vec::new(),
        }
    }

    pub fn list(&mut self) -> ApiResult<Projects> {
        let mut projects = Vec::new();
        for (id, name) in self.store.list().map_err(internal)? {
            projects.push(match self.store.load(&id) {
                Ok(b) => ProjectSummary {
                    id,
                    name: b.name,
                    revision: b.revision,
                    problem: None,
                },
                Err(_) => ProjectSummary {
                    id,
                    name,
                    revision: 0,
                    problem: Some(
                        "The stored project file failed validation and was left unchanged.".into(),
                    ),
                },
            });
        }
        projects.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
        Ok(Projects { projects })
    }

    pub fn create(&mut self, p: CreateParams) -> ApiResult<ProjectState> {
        let (name, goal) = (p.name.trim(), p.goal.trim());
        let mut b = match p.template.as_str() {
            "blank" => {
                if name.is_empty() || goal.is_empty() {
                    return Err(invalid("A blank project needs a name and a goal"));
                }
                samples::blank(name, goal)
            }
            "frame-lab" => samples::frame_lab(),
            "inventory" => samples::inventory(),
            _ => {
                return Err(invalid(
                    "Unknown template. Use blank, frame-lab or inventory",
                ));
            }
        };
        b.id = domain::id("project");
        if !name.is_empty() {
            b.name = name.to_owned();
        }
        if !goal.is_empty() {
            b.goal = goal.to_owned();
        }
        edit::validate(&b).map_err(rejected)?;
        if let Err(error) = self.store.create(&b) {
            self.take_back(&b.id, None);
            return Err(unwritten(error));
        }
        state(b, None)
    }

    pub fn open_project(&mut self, p: OpenParams) -> ApiResult<ProjectState> {
        let b = self.load(&p.project)?;
        state(b, p.focus.as_deref())
    }

    pub fn edit(&mut self, p: EditParams) -> ApiResult<Written> {
        let via = if p.instruction {
            "instruction"
        } else {
            "direct"
        };
        let content = json!({"edit": p.edit, "instruction": p.instruction});
        let request = Write {
            method: "project.edit",
            project: &p.project,
            base: p.base,
            change: &p.change,
            via,
            focus: p.focus.as_deref(),
            content,
        };
        self.write(request, |b| {
            let next = edit::apply(b, &p.edit, p.instruction).map_err(rejected)?;
            Ok((next, describe(&p.edit, b)))
        })
    }

    pub fn propose(&mut self, p: ProposeParams) -> ApiResult<Proposed> {
        let b = self.load(&p.project)?;
        known_node(&b, &p.focus)?;
        let proposal = domain::proposal_for(&b, &p.focus).map_err(rejected)?;
        Ok(Proposed { proposal })
    }

    pub fn impact(&mut self, p: ImpactParams) -> ApiResult<Impact> {
        let b = self.load(&p.project)?;
        known_node(&b, &p.proposal.node)?;
        known_field(&b, &p.proposal)?;
        policy::impact(&b, &p.proposal).map_err(rejected)
    }

    pub fn confirm(&mut self, p: ConfirmParams) -> ApiResult<Written> {
        let summary = format!(
            "Confirmed {} on {} as {}",
            p.proposal.field,
            p.proposal.node,
            clip(&p.proposal.value, 80)
        );
        let request = Write {
            method: "project.confirm",
            project: &p.project,
            base: p.base,
            change: &p.change,
            via: "confirm",
            focus: p.focus.as_deref(),
            content: json!({"proposal": p.proposal}),
        };
        self.write(request, |b| {
            known_node(b, &p.proposal.node)?;
            policy::confirmable(b, &p.proposal).map_err(rejected)?;
            let next = edit::approve(b, &p.proposal).map_err(rejected)?;
            Ok((next, sentence(&summary)))
        })
    }

    pub fn revert(&mut self, p: RevertParams) -> ApiResult<Written> {
        self.load(&p.project)?;
        let target = self.find_change(&p.project, &p.target)?;
        let request = Write {
            method: "project.revert",
            project: &p.project,
            base: p.base,
            change: &p.change,
            via: "revert",
            focus: p.focus.as_deref(),
            content: json!({"target": p.target}),
        };
        self.write(request, |b| {
            let next = edit::revert(b, &target).map_err(|e| {
                conflict(format!(
                    "This change cannot be undone on its own. {}",
                    sentence(&e.to_string())
                ))
            })?;
            Ok((next, format!("Reverted change {}.", p.target)))
        })
    }

    pub fn history(&mut self, p: HistoryParams) -> ApiResult<Changes> {
        self.load(&p.project)?;
        if !(1..=MAX_HISTORY).contains(&p.limit) {
            return Err(invalid("The limit must be between 1 and 500"));
        }
        let limit = usize::try_from(p.limit).map_err(internal)?;
        let changes = match p.before.as_deref() {
            None => self.store.history(&p.project, limit),
            Some(before) => {
                // Only a committed change of this project can be a place in its
                // ledger. Any other ID is refused, so a client cannot tell a
                // change of another project from one that does not exist.
                if !valid_id(before) || self.owner(before)?.as_deref() != Some(&p.project) {
                    return Err(invalid("Unknown change"));
                }
                self.store.history_before(&p.project, before, limit)
            }
        }
        .map_err(damaged)?;
        Ok(Changes {
            changes: changes.iter().map(change_of).collect(),
        })
    }

    pub fn change(&mut self, p: ChangeParams) -> ApiResult<ChangeDetail> {
        self.load(&p.project)?;
        let h = self.find_change(&p.project, &p.id)?;
        Ok(ChangeDetail {
            change: change_of(&h),
            before: h.before,
            after: h.after,
        })
    }

    pub fn export(&mut self, p: ExportParams) -> ApiResult<Exported> {
        let b = self.load(&p.project)?;
        // The store only accepts a blueprint whose compact serialization is
        // its exact stored text.
        let json = serde_json::to_string(&b).map_err(internal)?;
        Ok(Exported { json })
    }

    pub fn preview(&mut self, p: PreviewParams) -> ApiResult<Packet> {
        let b = self.load(&p.project)?;
        if !(p.focus.is_empty() && b.nodes.is_empty()) {
            known_node(&b, &p.focus)?;
        }
        if let Some(proposal) = &p.proposal {
            known_node(&b, &proposal.node)?;
            known_field(&b, proposal)?;
        }
        let options = Options {
            focus: p.focus,
            role: p.role,
            provider: p.provider,
            proposal: p.proposal,
            excluded: p.excluded,
            budget: p.budget,
            progress: Vec::new(),
        };
        // The same list a dispatch passes, so a preview and a dispatch with the
        // same options are byte-identical.
        let observations = runtime::observations(self.store.db(), &p.project).map_err(stored)?;
        context::build(&b, &options, &observations).map_err(rejected)
    }

    /// A run method works on a project that exists and can be read. A project
    /// that exists and cannot be read is `damaged`. Anything else is left to
    /// the run method, which names what it cannot find.
    pub fn guard(&mut self, project: &str) -> ApiResult<()> {
        if valid_id(project)
            && self
                .store
                .list()
                .map_err(internal)?
                .iter()
                .any(|(id, _)| id == project)
        {
            self.store.load(project).map_err(damaged)?;
        }
        Ok(())
    }

    /// Existing and healthy, or the reason why not.
    fn load(&mut self, project: &str) -> ApiResult<Blueprint> {
        if !valid_id(project) {
            return Err(invalid("Invalid project ID"));
        }
        let known = self
            .store
            .list()
            .map_err(internal)?
            .iter()
            .any(|(id, _)| id == project);
        if !known {
            return Err(not_found("Unknown project"));
        }
        self.store.load(project).map_err(damaged)
    }

    /// Which project a committed change belongs to.
    fn owner(&self, change: &str) -> ApiResult<Option<String>> {
        self.store
            .db()
            .query_row(
                "SELECT project FROM store_versions WHERE change_id=?1 AND pending=0",
                [change],
                |row| row.get(0),
            )
            .optional()
            .map_err(internal)
    }

    fn find_change(&mut self, project: &str, change: &str) -> ApiResult<History> {
        if !valid_id(change) {
            return Err(invalid("Invalid change ID"));
        }
        if self.owner(change)?.as_deref() != Some(project) {
            return Err(not_found("Unknown change"));
        }
        self.store.get_change(project, change).map_err(damaged)
    }

    fn receipt(&self, change: &str) -> ApiResult<Option<String>> {
        self.store
            .db()
            .query_row(
                "SELECT request FROM api_receipts WHERE change_id=?1",
                [change],
                |row| row.get(0),
            )
            .optional()
            .map_err(internal)
    }

    /// After a refused write: puts back what the store left in place, so that
    /// the write is not applied later, and drops its receipt. When the store
    /// cannot put it back, the receipt stays, because the write may still land.
    fn take_back(&mut self, project: &str, change: Option<&str>) {
        if self.store.withdraw(project, change).is_err() {
            return;
        }
        if let Some(change) = change {
            let _ = self.store.db().execute(
                "DELETE FROM api_receipts WHERE change_id=?1
                 AND NOT EXISTS (SELECT 1 FROM store_versions WHERE change_id=?1)",
                [change],
            );
        }
    }

    /// Applies one write: replay, stale check, new revision, in that order.
    fn write(
        &mut self,
        w: Write<'_>,
        produce: impl FnOnce(&Blueprint) -> ApiResult<(Blueprint, String)>,
    ) -> ApiResult<Written> {
        if !valid_id(w.change) {
            return Err(invalid("Invalid change ID"));
        }
        let current = self.load(w.project)?;
        let request = digest(
            &serde_json::to_vec(&json!({
                "method": w.method,
                "project": w.project,
                "base": w.base,
                "content": w.content,
            }))
            .map_err(internal)?,
        );
        if let Some(owner) = self.owner(w.change)? {
            // The identical request: report the stored result and apply nothing.
            // The receipt, not a recomputation, decides what "identical" means,
            // because applying an edit can mint new record IDs.
            if owner == w.project && self.receipt(w.change)?.as_deref() == Some(&request) {
                let stored = self
                    .store
                    .get_change(w.project, w.change)
                    .map_err(damaged)?;
                return written(&stored, w.focus);
            }
            return Err(conflict(
                "This change ID was already used with different content",
            ));
        }
        if w.base != current.revision {
            return Err(fail(
                ErrorKind::Stale,
                "The project changed since it was loaded. Reload it and review what changed",
            ));
        }
        let (after, summary) = produce(&current)?;
        let history = History {
            id: w.change.to_owned(),
            summary,
            via: w.via.to_owned(),
            at: now(),
            before: current,
            after,
        };
        // The receipt goes in first. A crash in between leaves a receipt for a
        // change that does not exist, which the next attempt replaces.
        self.store
            .db()
            .execute(
                "INSERT OR REPLACE INTO api_receipts (change_id, project, request) VALUES (?1,?2,?3)",
                params![w.change, w.project, request],
            )
            .map_err(internal)?;
        if let Err(error) = self.store.commit(&history) {
            self.take_back(w.project, Some(w.change));
            return Err(unwritten(error));
        }
        written(&history, w.focus)
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

fn known_node(b: &Blueprint, id: &str) -> ApiResult<()> {
    if b.nodes.iter().any(|n| n.id == id) {
        Ok(())
    } else {
        Err(not_found("Unknown feature"))
    }
}

/// The part of `project.impact` that judges `proposal.field`, so that
/// `context.preview` refuses the same field with the same kind and sentence.
fn known_field(b: &Blueprint, p: &Proposal) -> ApiResult<()> {
    if p.field.trim().is_empty() {
        return Err(invalid(
            "A proposal requires a feature, field, value and reason",
        ));
    }
    if !policy::proposable(b, p) {
        return Err(invalid("Proposal field does not exist"));
    }
    Ok(())
}

fn state(blueprint: Blueprint, focus: Option<&str>) -> ApiResult<ProjectState> {
    let evaluation = policy::evaluate(&blueprint, focus.unwrap_or("")).map_err(internal)?;
    Ok(ProjectState {
        fingerprint: blueprint.fingerprint(),
        evaluation,
        blueprint,
    })
}

fn written(h: &History, focus: Option<&str>) -> ApiResult<Written> {
    Ok(Written {
        state: state(h.after.clone(), focus)?,
        change: change_of(h),
    })
}

/// The public face of a stored change. `before` and `after` are fingerprints
/// of the stored states, so a move has equal values.
pub fn change_of(h: &History) -> Change {
    Change {
        id: h.id.clone(),
        summary: h.summary.clone(),
        via: h.via.clone(),
        at: h.at,
        revision: h.after.revision,
        touched: touched(&h.before, &h.after),
        before: h.before.fingerprint(),
        after: h.after.fingerprint(),
    }
}

/// IDs of nodes, edges, records, cases and items that were added, removed or
/// changed, positions and folding included.
pub fn touched(before: &Blueprint, after: &Blueprint) -> Vec<String> {
    fn rows<T: PartialEq>(
        out: &mut BTreeSet<String>,
        old: &[T],
        new: &[T],
        id: impl Fn(&T) -> &str,
    ) {
        let old: BTreeMap<&str, &T> = old.iter().map(|r| (id(r), r)).collect();
        let new: BTreeMap<&str, &T> = new.iter().map(|r| (id(r), r)).collect();
        for (key, row) in &new {
            if old.get(key) != Some(row) {
                out.insert((*key).to_owned());
            }
        }
        for key in old.keys().filter(|key| !new.contains_key(*key)) {
            out.insert((*key).to_owned());
        }
    }
    let mut out = BTreeSet::new();
    rows(&mut out, &before.nodes, &after.nodes, |r| &r.id);
    rows(&mut out, &before.edges, &after.edges, |r| &r.id);
    rows(&mut out, &before.records, &after.records, |r| &r.id);
    rows(&mut out, &before.cases, &after.cases, |r| &r.id);
    rows(&mut out, &before.items, &after.items, |r| &r.id);
    out.into_iter().collect()
}

fn count(n: usize, noun: &str) -> String {
    format!("{n} {noun}{}", if n == 1 { "" } else { "s" })
}

/// The kind of a node as the protocol spells it (`source`, `resolver`, `gallery`, `check`, `feature`).
fn kind_word(kind: NodeKind) -> &'static str {
    match kind {
        NodeKind::Source => "source",
        NodeKind::Resolver => "resolver",
        NodeKind::Gallery => "gallery",
        NodeKind::Check => "check",
        NodeKind::Feature => "feature",
    }
}

/// The summary of an edit, in words. `b` is the project before the edit, which says what kind of
/// node a removal took away.
fn describe(e: &Edit, b: &Blueprint) -> String {
    let text = match e {
        Edit::Project { .. } => "Updated the project name and goal".to_owned(),
        Edit::AddNode { node } => format!("Added {} {}", kind_word(node.kind), node.id),
        Edit::Rename { id, title, .. } => format!(
            "Renamed {} {id} to {}",
            b.node(id).map_or("node", |n| kind_word(n.kind)),
            clip(title, 80)
        ),
        Edit::RemoveNode { id } => format!(
            "Removed {} {id}",
            b.node(id).map_or("node", |n| kind_word(n.kind))
        ),
        Edit::Move { positions } => format!("Moved {}", count(positions.len(), "card")),
        Edit::Fold { ids, folded } => format!(
            "{} {}",
            if *folded { "Folded" } else { "Unfolded" },
            count(ids.len(), "card")
        ),
        Edit::Connect { edge } => format!("Connected {} to {}", edge.from, edge.to),
        Edit::Disconnect { id } => format!("Removed connection {id}"),
        Edit::SetValue {
            node,
            field,
            value,
            kind,
            ..
        } => format!(
            "Set {field} on {node} to {} as {}",
            clip(value, 80),
            match kind {
                Kind::Decision => "a decision",
                Kind::Guard => "a guard",
                Kind::Assumption => "an assumption",
            }
        ),
        Edit::PutCase { case } => format!("Saved case {}", case.id),
        Edit::RemoveCase { id } => format!("Removed case {id}"),
        Edit::PutItem { item } => format!("Saved item {}", item.id),
        Edit::RemoveItem { id } => format!("Removed item {id}"),
    };
    sentence(&text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use domain::{Node, NodeKind, Position};

    fn api() -> (tempfile::TempDir, Api) {
        let dir = tempfile::tempdir().expect("temporary folder");
        let api = Api::open(dir.path()).expect("store");
        (dir, api)
    }

    fn frame_lab(api: &mut Api) -> ProjectState {
        api.create(CreateParams {
            template: "frame-lab".into(),
            name: String::new(),
            goal: String::new(),
        })
        .expect("created")
    }

    fn mv(project: &str, base: u64, change: &str, x: f64) -> EditParams {
        EditParams {
            project: project.into(),
            base,
            change: change.into(),
            edit: Edit::Move {
                positions: vec![Position {
                    id: "pair".into(),
                    x,
                    y: 2.0,
                }],
            },
            instruction: false,
            focus: None,
        }
    }

    fn kind<T: std::fmt::Debug>(result: ApiResult<T>) -> ErrorKind {
        result.expect_err("an error").kind
    }

    #[test]
    fn create_gives_a_new_project_with_the_template_evaluation() {
        let (_dir, mut api) = api();
        let a = frame_lab(&mut api);
        let b = frame_lab(&mut api);
        assert_ne!(a.blueprint.id, b.blueprint.id);
        assert_eq!(a.evaluation.groups.len(), 3);
        assert_eq!(a.evaluation.collisions, 1);
        assert_eq!(a.evaluation.originals, 5);
        let listed = api.list().expect("list").projects;
        assert_eq!(listed.len(), 2);
        assert!(
            listed
                .iter()
                .all(|p| p.problem.is_none() && p.revision == 1)
        );
        assert_eq!(
            kind(api.create(CreateParams {
                template: "blank".into(),
                name: " ".into(),
                goal: "x".into(),
            })),
            ErrorKind::Invalid
        );
    }

    #[test]
    fn a_move_keeps_the_fingerprint_and_a_replay_adds_nothing() {
        let (_dir, mut api) = api();
        let project = frame_lab(&mut api).blueprint.id;
        let first = api.edit(mv(&project, 1, "move-1", 5.0)).expect("moved");
        assert_eq!(first.change.before, first.change.after);
        assert_eq!(first.change.touched, ["pair"]);
        assert_eq!(first.change.revision, 2);
        let again = api.edit(mv(&project, 1, "move-1", 5.0)).expect("replayed");
        assert_eq!(again.change, first.change);
        assert_eq!(again.state.blueprint, first.state.blueprint);
        assert_eq!(
            kind(api.edit(mv(&project, 1, "move-1", 6.0))),
            ErrorKind::Conflict
        );
        assert_eq!(
            kind(api.edit(mv(&project, 1, "move-2", 6.0))),
            ErrorKind::Stale
        );
        let open = OpenParams {
            project: project.clone(),
            focus: None,
        };
        assert_eq!(api.open_project(open).expect("open").blueprint.revision, 2);
        let history = api
            .history(HistoryParams {
                project,
                limit: 10,
                before: None,
            })
            .expect("history");
        assert_eq!(history.changes.len(), 1);
    }

    #[test]
    fn a_blank_project_refuses_a_bad_edit_without_changing() {
        let (_dir, mut api) = api();
        let project = api
            .create(CreateParams {
                template: "blank".into(),
                name: "Notes".into(),
                goal: "Aim".into(),
            })
            .expect("created")
            .blueprint
            .id;
        let node = Node {
            id: "n1".into(),
            title: "One".into(),
            detail: String::new(),
            kind: NodeKind::Source,
            x: 0.0,
            y: 0.0,
            folded: false,
        };
        let add = |edit, base, change: &str| EditParams {
            project: project.clone(),
            base,
            change: change.into(),
            edit,
            instruction: true,
            focus: None,
        };
        let added = api
            .edit(add(Edit::AddNode { node }, 1, "add-1"))
            .expect("added");
        assert_eq!(added.change.via, "instruction");
        let removed = add(Edit::RemoveNode { id: "zz".into() }, 2, "rm-1");
        assert_eq!(kind(api.edit(removed)), ErrorKind::Invalid);
        let open = OpenParams {
            project,
            focus: None,
        };
        assert_eq!(api.open_project(open).expect("open").blueprint.revision, 2);
    }

    #[test]
    fn the_summary_of_an_added_or_removed_node_names_its_kind() {
        let (_dir, mut api) = api();
        let project = api
            .create(CreateParams {
                template: "blank".into(),
                name: "Notes".into(),
                goal: "Aim".into(),
            })
            .expect("created")
            .blueprint
            .id;
        let kinds = [
            (NodeKind::Source, "source"),
            (NodeKind::Resolver, "resolver"),
            (NodeKind::Gallery, "gallery"),
            (NodeKind::Check, "check"),
            (NodeKind::Feature, "feature"),
        ];
        let node = |id: &str, kind| Node {
            id: id.into(),
            title: id.into(),
            detail: String::new(),
            kind,
            x: 0.0,
            y: 0.0,
            folded: false,
        };
        let edit = |edit, base, change: &str| EditParams {
            project: project.clone(),
            base,
            change: change.into(),
            edit,
            instruction: false,
            focus: None,
        };
        let mut base = 1;
        for (kind, word) in kinds {
            let id = format!("n-{word}");
            let added = api
                .edit(edit(
                    Edit::AddNode {
                        node: node(&id, kind),
                    },
                    base,
                    &format!("add-{word}"),
                ))
                .expect("added");
            assert_eq!(added.change.summary, format!("Added {word} {id}."));
            base += 1;
            let removed = api
                .edit(edit(
                    Edit::RemoveNode { id: id.clone() },
                    base,
                    &format!("rm-{word}"),
                ))
                .expect("removed");
            assert_eq!(removed.change.summary, format!("Removed {word} {id}."));
            base += 1;
        }
        // A rename names the kind too, and a move or a fold counts cards.
        let steps = [
            (
                Edit::AddNode {
                    node: node("kept", NodeKind::Check),
                },
                "Added check kept.",
            ),
            (
                Edit::Rename {
                    id: "kept".into(),
                    title: "Kept check".into(),
                    detail: String::new(),
                },
                "Renamed check kept to Kept check.",
            ),
            (
                Edit::Move {
                    positions: vec![Position {
                        id: "kept".into(),
                        x: 40.0,
                        y: 8.0,
                    }],
                },
                "Moved 1 card.",
            ),
            (
                Edit::Fold {
                    ids: vec!["kept".into()],
                    folded: true,
                },
                "Folded 1 card.",
            ),
        ];
        for (i, (step, words)) in steps.into_iter().enumerate() {
            let done = api
                .edit(edit(step, base, &format!("step-{i}")))
                .expect("step");
            assert_eq!(done.change.summary, words);
            base += 1;
        }
        // Only a node that is a feature is called one: the same words stand in the history.
        let history = api
            .history(HistoryParams {
                project,
                limit: 20,
                before: None,
            })
            .expect("history");
        let words: Vec<_> = history.changes.iter().map(|c| c.summary.as_str()).collect();
        assert_eq!(words.iter().filter(|s| s.contains("feature")).count(), 2);
        assert!(words.contains(&"Added resolver n-resolver."));
        assert!(words.contains(&"Removed check n-check."));
    }

    #[test]
    fn unknown_and_damaged_projects_are_told_apart() {
        let (dir, mut api) = api();
        let project = frame_lab(&mut api).blueprint.id;
        let healthy = frame_lab(&mut api).blueprint.id;
        let open = |project: &str| OpenParams {
            project: project.into(),
            focus: None,
        };
        assert_eq!(kind(api.open_project(open("missing"))), ErrorKind::NotFound);
        assert_eq!(kind(api.open_project(open("../x"))), ErrorKind::Invalid);
        let file = dir
            .path()
            .join(STORE_DIR)
            .join("projects")
            .join(format!("{project}.json"));
        std::fs::write(&file, b"{").expect("overwrite");
        let error = api.open_project(open(&project)).expect_err("damaged");
        assert_eq!(error.kind, ErrorKind::Damaged);
        assert!(!error.message.contains(&project));
        assert_eq!(std::fs::read(&file).expect("read"), b"{");
        let listed = api.list().expect("list").projects;
        let bad = listed.iter().find(|p| p.id == project).expect("listed");
        assert!(bad.problem.is_some());
        assert_eq!(
            kind(api.edit(mv(&project, 1, "move-1", 1.0))),
            ErrorKind::Damaged
        );
        assert!(api.open_project(open(&healthy)).is_ok());
    }

    #[test]
    fn confirming_an_assumption_as_it_stands_changes_its_source_only() {
        let (_dir, mut api) = api();
        let made = frame_lab(&mut api);
        let project = made.blueprint.id.clone();
        let confirm = |base: u64, change: &str| ConfirmParams {
            project: project.clone(),
            base,
            change: change.into(),
            proposal: Proposal {
                node: "reader-B".into(),
                field: "formats".into(),
                value: "ARW, JPG".into(),
                reason: "Confirmed as it stands.".into(),
            },
            focus: None,
        };
        let confirmed = api.confirm(confirm(1, "as-it-stands")).expect("confirmed");
        let b = &confirmed.state.blueprint;
        let now = b.current("reader-B", "formats").expect("the field");
        assert_eq!(
            (now.id.as_str(), now.kind, now.origin, now.value.as_str()),
            ("D09", Kind::Decision, domain::Origin::Confirmed, "ARW, JPG")
        );
        assert_eq!(now.supersedes.as_deref(), Some("A09"));
        // The other assumptions keep their source, and nothing is evaluated differently.
        for id in ["A04", "A07"] {
            assert!(b.active().any(|r| r.id == id && r.kind == Kind::Assumption));
        }
        assert_eq!(confirmed.state.evaluation, made.evaluation);
        // A value the user already confirmed has nothing left to confirm.
        let again = api.confirm(confirm(2, "again")).expect_err("refused");
        assert_eq!(again.kind, ErrorKind::Invalid);
        assert_eq!(again.message, "Proposal does not change the field.");
    }

    #[test]
    fn confirm_and_revert_round_trip() {
        let (_dir, mut api) = api();
        let project = frame_lab(&mut api).blueprint.id;
        let proposal = api
            .propose(ProposeParams {
                project: project.clone(),
                focus: "pair".into(),
            })
            .expect("proposal")
            .proposal;
        let confirmed = api
            .confirm(ConfirmParams {
                project: project.clone(),
                base: 1,
                change: "confirm-1".into(),
                proposal,
                focus: Some("pair".into()),
            })
            .expect("confirmed");
        assert_eq!(confirmed.state.evaluation.passed, 4);
        assert_eq!(confirmed.change.via, "confirm");
        let reverted = api
            .revert(RevertParams {
                project,
                base: 2,
                change: "undo-1".into(),
                target: "confirm-1".into(),
                focus: Some("pair".into()),
            })
            .expect("reverted");
        assert_eq!(reverted.state.blueprint.revision, 3);
        assert_eq!(reverted.state.evaluation.passed, 3);
    }

    #[test]
    fn a_resolver_without_a_partition_record_is_previewed_confirmed_and_reverted() {
        let (_dir, mut api) = api();
        let mut b = crate::policy::shelf();
        b.id = domain::id("project");
        api.store().create(&b).expect("stored");
        let project = b.id.clone();
        let proposal = api
            .propose(ProposeParams {
                project: project.clone(),
                focus: "tidy".into(),
            })
            .expect("proposal")
            .proposal;
        assert_eq!(proposal.value, "bucket+key");
        let params = |proposal: &Proposal| ImpactParams {
            project: project.clone(),
            proposal: proposal.clone(),
        };
        let preview = |api: &mut Api, proposal: &Proposal| {
            api.preview(PreviewParams {
                project: project.clone(),
                focus: "tidy".into(),
                role: domain::Role::Implementation,
                provider: domain::Provider::Local,
                proposal: Some(proposal.clone()),
                excluded: Vec::new(),
                budget: 1 << 20,
            })
        };
        let confirm = |api: &mut Api, base: u64, change: &str, proposal: &Proposal| {
            api.confirm(ConfirmParams {
                project: project.clone(),
                base,
                change: change.into(),
                proposal: proposal.clone(),
                focus: Some("tidy".into()),
            })
        };
        let seen = api.impact(params(&proposal)).expect("a preview");
        assert_eq!(seen.before.groups.len(), 2);
        assert_eq!(seen.after.groups.len(), 3);
        assert_eq!(seen.preserved, [b.records[0].id.clone()]);
        preview(&mut api, &proposal).expect("a context");
        let stored = api.store().load(&project).expect("project");
        assert_eq!(stored, b, "a preview writes nothing");

        // The same refusal, with the same kind and sentence, from all three.
        let other = Proposal {
            field: "formats".into(),
            ..proposal.clone()
        };
        for error in [
            api.impact(params(&other)).unwrap_err(),
            confirm(&mut api, b.revision, "other", &other).unwrap_err(),
            preview(&mut api, &other).unwrap_err(),
        ] {
            assert_eq!(error.kind, ErrorKind::Invalid);
            assert_eq!(error.message, "Proposal field does not exist.");
        }
        let same = Proposal {
            value: "key".into(),
            ..proposal.clone()
        };
        let error = api.impact(params(&same)).unwrap_err();
        assert_eq!(error.message, "Proposal does not change the field.");

        let base = stored.revision;
        let first = confirm(&mut api, base, "first", &proposal).expect("confirmed");
        assert_eq!(first.state.blueprint.revision, base + 1);
        assert_eq!(first.state.evaluation, seen.after);
        assert_eq!(first.change.via, "confirm");
        assert_eq!(first.change.touched, ["D01"]);
        let replay = confirm(&mut api, base, "first", &proposal).expect("the stored result");
        assert_eq!(replay.change, first.change);
        assert_eq!(replay.state.blueprint, first.state.blueprint);
        let error = confirm(&mut api, base + 1, "second", &proposal).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Invalid);
        assert_eq!(error.message, "Proposal does not change the field.");

        let reverted = api
            .revert(RevertParams {
                project: project.clone(),
                base: base + 1,
                change: "undo".into(),
                target: "first".into(),
                focus: Some("tidy".into()),
            })
            .expect("reverted");
        assert_eq!(reverted.state.blueprint.records, b.records);
        assert_eq!(reverted.state.evaluation, seen.before);
    }
}
