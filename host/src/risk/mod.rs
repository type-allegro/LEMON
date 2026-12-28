//! Risk signals (docs/extension.md section 16).
//!
//! `rules` reads a command, a path or a tool call and says which kinds of risk it has: with the
//! table of commands that write files (`writers`) and the reader of programs on a command line
//! (`programs`). `seen` looks at the paths a command named once it has run. `store`
//! keeps what was found: `risk` events in the session and episode of the event, the `risks` table
//! and the session's `risk` count; `catch_up` is the one call the journal makes inside every
//! transaction to detect risk in the events just stored.
//!
//! What other slices call:
//! - `catch_up(&Connection)`: called by `Journal::transact` (host/src/journal.rs) before it commits.
//! - `before_tool(&Connection, session, &Call, at)`: a pre-tool hook, from the input.
//! - `approval_signals(&Connection, session, approval, &Call, at)`: the `risk` list of an approval;
//!   the signals its hook stored already learn the approval.
//! - `approval_does(&Connection, session, &Call, reads)`: what a command of an approval does to files
//!   inside the repository, in plain words.
//! - `approval_decided(&Connection, approval)`: when an approval is decided; stores its signals
//!   as `risk` events.
//! - `signals(&Connection, session)` and `counts(&Connection, session)`: the risks of a whole
//!   session, for `journal.session` and the session record.
//! - `rule_allows(signals, rule_risk, always_ask)`: may an always-allow rule approve the request.
mod address;
mod does;
mod paths;
mod places;
pub(crate) use paths::leaves_the_folder;
mod printed;
mod programs;
mod rules;
mod seen;
mod session;
pub(crate) mod shell;
mod store;
mod text;
#[cfg(test)]
mod windows_tests;
mod writers;

use serde::{Deserialize, Serialize};

pub use paths::Scope;
pub use rules::{
    Finding, MASS_DELETE, Why, classify_command, classify_read, classify_tool, classify_write,
    makes_commit,
};
pub(crate) use rules::{bare, positionals};
pub use session::{RiskCount, count, counts, signals};
pub use store::{
    Call, approval_decided, approval_does, approval_signals, before_tool, catch_up, catch_up_runs,
    catch_up_time,
};
pub use text::coded_text;

/// The kinds of section 16.1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    OutsideWrite,
    MassDelete,
    Network,
    Secret,
    Force,
    Dependencies,
}

impl Kind {
    pub const ALL: [Kind; 6] = [
        Kind::OutsideWrite,
        Kind::MassDelete,
        Kind::Network,
        Kind::Secret,
        Kind::Force,
        Kind::Dependencies,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::OutsideWrite => "outside-write",
            Kind::MassDelete => "mass-delete",
            Kind::Network => "network",
            Kind::Secret => "secret",
            Kind::Force => "force",
            Kind::Dependencies => "dependencies",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == text)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Warn,
    Danger,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Warn => "warn",
            Severity::Danger => "danger",
        }
    }
}

/// `RiskSignal` of docs/extension.md section 22.2.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RiskSignal {
    pub id: String,
    pub kind: Kind,
    pub severity: Severity,
    pub text: crate::coded::Coded,
    pub event: Option<i64>,
    pub approval: Option<String>,
    pub path: Option<String>,
    pub command: Option<String>,
    pub at: i64,
}

/// May an always-allow rule approve a request that carries `signals`? `rule_risk` is the
/// `ApprovalRule.risk` of the rule (the kinds it was made for) and `always_ask` the setting
/// `lemon.risk.alwaysAsk`.
///
/// With the setting off any matching rule approves. With it on, a rule approves only a request
/// whose risk it was made for (section 8.4): every `danger` signal's kind is one of the rule's, or
/// when the request has no `danger` signal, every signal's kind is. A rule made for the worse risk
/// of a call also covers the lesser one of the same call: `git push --force` is a `network` and a
/// `force` signal, and a rule made with `risk: ["force"]` approves it (check K5).
pub fn rule_allows(
    signals: &[RiskSignal],
    rule_risk: &[impl AsRef<str>],
    always_ask: bool,
) -> bool {
    if !always_ask {
        return true;
    }
    let covered = |s: &RiskSignal| rule_risk.iter().any(|k| k.as_ref() == s.kind.as_str());
    if signals.iter().any(|s| s.severity == Severity::Danger) {
        signals
            .iter()
            .filter(|s| s.severity == Severity::Danger)
            .all(covered)
    } else {
        signals.iter().all(covered)
    }
}

/// The distinct kinds of `signals`, in the order they first appear: what a rule made from this
/// request keeps as its `risk` (section 8.4).
pub fn kinds_of(signals: &[RiskSignal]) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    for s in signals {
        if !out.contains(&s.kind.as_str()) {
            out.push(s.kind.as_str());
        }
    }
    out
}
