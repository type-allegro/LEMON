//! Interpretation steps (docs/extension.md section 9): what an agent planned, suspected, found,
//! decided, verified and will do next, each labeled by who says so.
//!
//! A step has exactly one provenance (section 9.1): `claim` (the agent said it), `inference` (a
//! LEMON rule concluded it from facts, section 9.4) or `fact` (an observed event stated plainly).
//! No rule changes the provenance of a stored step.
//!
//! The parts:
//! - `classify`: the kind of a claim that does not name its own (section 9.3).
//! - `claude` and `codex`: readers of the lines an agent's stream or transcript holds (section
//!   9.2): claims, plans, plan updates and the thinking facts. Pure: lines in, `Draft`s out.
//! - `rules`: the facts and the inference rules of section 9.4, computed from the events of one
//!   episode, one event at a time (`rules::State`) or all at once (`rules::derive`, pure).
//! - `feed`: keeps the rules' state of the episodes that got events lately between
//!   transactions, so that a transaction costs its own events and not the whole episode.
//! - `list`: the to-do list an agent keeps with a tool of its own, followed call by call.
//! - `plan`: the session's plan, the items of its newest plan step with the status updates of
//!   the steps after it applied in time order.
//! - `store`: the rows of the `steps` table: storing a `Draft` once, superseding plans, reading
//!   steps back as the `Step` of section 22.2.
//!
//! What other slices call (the exact lines are in `WIRING.md`):
//! - `catch_up(&Connection)`: called by `Journal::transact` (host/src/journal.rs) before it
//!   commits, next to `risk::catch_up`. It stores the facts and rule steps of the episodes that
//!   got events, links every new event to its step (`Event.step`) and keeps `sessions.plan`.
//! - `store::record(&Connection, session, at, &[Draft])`: stores drafts in one place.
//! - `store::record_parsed(&Connection, session, &Parsed)`: stores what a reader of a driven
//!   stream, a transcript, a rollout or the daemon found, with its thinking facts.
//! - `store::since`, `store::of_session`, `store::of_episode`: the `steps` of `journal.since`,
//!   `journal.session` and `journal.episode`.
pub mod classify;
pub mod claude;
pub mod codex;
mod feed;
pub mod list;
pub mod plan;
pub mod rules;
pub mod store;

use crate::{coded::Coded, journal::Kept};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub use claude::{Parsed, Reader as ClaudeReader, Thinking};
pub use codex::Reader as CodexReader;
pub use store::{Put, of_episode, of_session, record, record_parsed, since};

/// Who says a step (section 9.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provenance {
    Claim,
    Inference,
    Fact,
}

impl Provenance {
    pub fn as_str(self) -> &'static str {
        match self {
            Provenance::Claim => "claim",
            Provenance::Inference => "inference",
            Provenance::Fact => "fact",
        }
    }
}

/// Who named a step's kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KindBy {
    Agent,
    Lemon,
}

impl KindBy {
    pub fn as_str(self) -> &'static str {
        match self {
            KindBy::Agent => "agent",
            KindBy::Lemon => "lemon",
        }
    }
}

/// The step kinds of section 9.1.
pub const KINDS: [&str; 10] = [
    "plan",
    "hypothesis",
    "cause",
    "decision",
    "verify",
    "next",
    "progress",
    "fixed",
    "blocked",
    "done",
];

/// The plan statuses of section 9.1.
pub const STATUSES: [&str; 4] = ["pending", "in_progress", "completed", "blocked"];

/// The static form of a kind name, `None` when it is not one.
pub fn kind_name(text: &str) -> Option<&'static str> {
    KINDS.into_iter().find(|k| *k == text)
}

/// The static form of a status name; the words agents use are accepted (`done`, `complete`).
pub fn status_name(text: &str) -> Option<&'static str> {
    let flat = text.trim().to_lowercase().replace([' ', '-'], "_");
    match flat.as_str() {
        "pending" | "todo" | "not_started" | "queued" => Some("pending"),
        "in_progress" | "inprogress" | "active" | "running" | "doing" => Some("in_progress"),
        "completed" | "complete" | "done" | "finished" => Some("completed"),
        "blocked" => Some("blocked"),
        _ => None,
    }
}

/// One item of a plan (`PlanItem`, section 9.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanItem {
    pub text: String,
    pub status: &'static str,
    pub source: String,
}

impl PlanItem {
    pub fn new(text: impl Into<String>, status: &'static str, source: &str) -> Self {
        Self {
            text: text.into(),
            status,
            source: source.to_owned(),
        }
    }

    pub fn json(&self) -> Value {
        json!({"text": self.text, "status": self.status, "source": self.source})
    }
}

/// How a draft that updates one plan item finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// By the item's number in the session's current plan, counted from 1 (a Codex commentary
    /// "Step 2 is blocked"). The store puts the item's own text into the step.
    Number(usize),
}

/// A step before it is stored.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub kind: &'static str,
    pub text: String,
    pub text_code: Option<Coded>,
    pub provenance: Provenance,
    pub source: String,
    pub kind_by: KindBy,
    pub status: Option<&'static str>,
    pub items: Vec<PlanItem>,
    pub events: Vec<i64>,
    pub at: i64,
    /// A step of this slot is updated in place instead of repeated (`investigating`, section
    /// 9.4). Kept in the step's `textCode.args.slot`.
    pub slot: Option<String>,
    pub target: Option<Target>,
    /// Events that belong to this step even though a step was stored before them: their
    /// `Event.step` becomes this step (the declined call of a denied approval, section 9.4).
    pub owns: Vec<i64>,
    /// Its reader tells each call once, and nobody else tells it: the same step at the same time is
    /// another one.
    pub once: bool,
}

impl Draft {
    pub fn new(
        kind: &'static str,
        text: impl Into<String>,
        provenance: Provenance,
        source: &str,
        at: i64,
    ) -> Self {
        Self {
            kind,
            text: text.into(),
            text_code: None,
            provenance,
            source: source.to_owned(),
            kind_by: KindBy::Agent,
            status: None,
            items: Vec::new(),
            events: Vec::new(),
            at,
            slot: None,
            target: None,
            owns: Vec::new(),
            once: false,
        }
    }

    pub fn coded(mut self, code: &'static str, args: Value) -> Self {
        self.text_code = Some(Coded::new(code, args, self.text.clone()));
        self
    }

    pub fn by(mut self, kind_by: KindBy) -> Self {
        self.kind_by = kind_by;
        self
    }

    pub fn with_items(mut self, items: Vec<PlanItem>) -> Self {
        self.items = items;
        self
    }

    pub fn with_status(mut self, status: Option<&'static str>) -> Self {
        self.status = status;
        self
    }

    pub fn with_events(mut self, events: Vec<i64>) -> Self {
        self.events = events;
        self
    }
}

/// How many events one `catch_up` call looks at.
const BATCH: i64 = 1000;
/// The `meta` key of the newest `seq` that `catch_up` has handled.
const MARK: &str = "steps_mark";

/// An event stored since the last call.
struct Fresh {
    id: i64,
    session: i64,
    episode: Option<i64>,
    kind: String,
}

thread_local! {
    static RUNS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// An event left this episode for another one (`journal/cursor.rs`): the next `catch_up` that
/// looks at the episode reads all its events again.
pub(crate) fn forget(c: &Connection, episode: i64) -> Result<()> {
    feed::forget(c, episode)
}

/// How many times `catch_up` ran on this thread, for tests.
#[doc(hidden)]
pub fn catch_up_runs() -> u64 {
    RUNS.with(std::cell::Cell::get)
}

/// Stores the steps the events stored since the last call lead to, in the transaction that
/// stored them: the facts and inference rules of section 9.4 for the episodes that got events,
/// the `step` of each new event (the newest step of its episode made before it, section 9.1) and of
/// those a new claim came before, and `sessions.plan` of the sessions whose plan steps changed. The
/// rules read only the events stored or changed since the last call (`feed`), so the work is
/// proportional to them and not to the episode. When nothing was stored since the last call it
/// reads two rows and writes nothing. At most 1000 events are looked at per call; the next call
/// carries on. Returns the number of steps stored or updated.
pub fn catch_up(c: &Connection) -> Result<usize> {
    RUNS.with(|runs| runs.set(runs.get() + 1));
    let (current, mark): (i64, i64) = c
        .prepare_cached(
            "SELECT (SELECT value FROM meta WHERE key='seq'),
                    COALESCE((SELECT value FROM meta WHERE key=?1), 0)",
        )?
        .query_row([MARK], |r| Ok((r.get(0)?, r.get(1)?)))?;
    if mark >= current {
        return Ok(0);
    }
    let mut fresh: Vec<(i64, Fresh)> = Vec::new();
    {
        // The limit is written into the statement: as a parameter SQLite plans it slowly.
        let mut stmt = c.prepare_cached(&format!(
            "SELECT seq, id, session, episode, kind FROM events WHERE seq>?1
             ORDER BY seq LIMIT {BATCH}"
        ))?;
        let mut rows = stmt.query([mark])?;
        while let Some(r) = rows.next()? {
            fresh.push((
                r.get(0)?,
                Fresh {
                    id: r.get(1)?,
                    session: r.get(2)?,
                    episode: r.get(3)?,
                    kind: r.get(4)?,
                },
            ));
        }
    }
    let full = i64::try_from(fresh.len()).unwrap_or(0) >= BATCH;
    let reached = fresh.last().map_or(mark, |(seq, _)| *seq);
    // The previous episode of a session that just got an instruction has ended: its rules run
    // again so that `unverified` can fire.
    let mut episodes: BTreeSet<i64> = BTreeSet::new();
    for (_, e) in &fresh {
        let Some(episode) = e.episode else { continue };
        episodes.insert(episode);
        if e.kind == "prompt"
            && let Some(before) = store::previous_episode(c, e.session, episode)?
        {
            episodes.insert(before);
        }
        // A check that ends late, or a change found late, belongs to the episode of its call: what
        // the turn left unchecked is said by the turn's last one.
        if matches!(e.kind.as_str(), "command" | "edit") {
            episodes.extend(store::rest_of_turn(c, e.session, episode)?);
        }
    }
    // Events are linked before the rules store steps: a step stored by this call (or moved by
    // it, as a slot update moves one) comes after every event of the call.
    for (_, e) in &fresh {
        if let Some(episode) = e.episode {
            store::link_event(c, e.id, e.session, episode)?;
        }
    }
    episodes.extend(store::take_later(c, mark)?);
    let mut cache = feed::take(c, mark)?;
    let mut stored = 0;
    for episode in episodes {
        stored += cache.run(c, episode)?;
    }
    // Plan steps stored outside `put` (`report_step` of the MCP server and of the ingest API)
    // change the session's plan as well.
    plan::refresh_since(c, mark)?;
    // Steps and sessions stored above took sequence numbers: they are handled too.
    let end: i64 = if full {
        reached
    } else {
        c.row("SELECT value FROM meta WHERE key='seq'", [], |r| r.get(0))?
    };
    c.run(
        "INSERT INTO meta(key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![MARK, end],
    )?;
    feed::give_back(c, cache, end)?;
    Ok(stored)
}
